/**
 * Web Worker chuyên trách:
 * 1. Phát dữ liệu giả lập (Mock Stream) ở tần suất 15–120 Hz mà không chạm tới UI thread.
 * 2. Kết nối WebSocket tới Ingest Server cục bộ để nhận & parse JSON (Frame / Status / Log) ngoài luồng chính.
 * 3. Gom lô (batch/coalesce) bản tin log chẩn đoán và trạng thái phiên trước khi đẩy lên UI để giữ vững FPS Canvas.
 */

let config = {
  source: 'mock',        // 'mock' | 'external'
  hz: 60,                // Tần suất phát mock (Hz)
  targetCount: 30,       // Số lượng đối tượng cơ sở
  pattern: 'patrol',     // 'patrol' | 'fluctuate' | 'burst'
  wsUrl: 'ws://127.0.0.1:8765?role=viewer'
};

let mockTimer = null;
let lastTickTime = performance.now();
let entities = [];
let nextEntitySeq = 1;
let ws = null;
let reconnectTimer = null;

// Thống kê tần suất gói tin khung hình (Hz) trong Worker
let packetCounter = 0;
let measuredHz = 0;
let lastRateMeasureTime = performance.now();

// Bộ đệm gom lô Log & Trạng thái phiên (tránh spam postMessage lên UI thread)
const LOG_FLUSH_INTERVAL_MS = 80;
const MAX_PENDING_LOGS = 400;
let pendingLogs = [];
let logFlushTimer = null;

const SESSION_FLUSH_INTERVAL_MS = 80;
let sessionState = {};
let sessionDirty = false;
let sessionFlushTimer = null;

const STATUS_POOL = ['normal', 'moving', 'alert'];
const PATTERN_LABELS = {
  patrol: 'Tuần tra ổn định',
  fluctuate: 'Biến thiên tải cao',
  burst: 'Tốc độ cao (Burst)'
};

function normalizeLogLevel(rawLevel, message = '') {
  if (rawLevel) {
    const lv = String(rawLevel).trim().toLowerCase();
    if (['error', 'err', 'fatal', 'critical', 'fail', 'failed', 'loi', 'lỗi'].includes(lv)) {
      return 'error';
    }
    if (['warn', 'warning', 'cảnh báo', 'canh bao', 'pending', 'retry', 'caution'].includes(lv)) {
      return 'warn';
    }
    return 'ok';
  }

  const upperMsg = String(message).trim().toUpperCase();
  if (upperMsg.startsWith('[ERR') || upperMsg.startsWith('[LỖI') || upperMsg.startsWith('ERROR:')) {
    return 'error';
  }
  if (upperMsg.startsWith('[WARN') || upperMsg.startsWith('[CẢNH BÁO') || upperMsg.startsWith('WARN:')) {
    return 'warn';
  }
  return 'ok';
}

function formatHexOrString(val) {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val === 0) return '0x0';
    return '0x' + Math.trunc(val).toString(16).toUpperCase();
  }
  return String(val);
}

function enqueueLog(entry) {
  pendingLogs.push(entry);
  if (pendingLogs.length > MAX_PENDING_LOGS) {
    pendingLogs.splice(0, pendingLogs.length - MAX_PENDING_LOGS);
  }
  if (logFlushTimer === null) {
    logFlushTimer = setTimeout(flushLogsNow, LOG_FLUSH_INTERVAL_MS);
  }
}

function enqueueLogs(entries) {
  if (!entries || entries.length === 0) return;
  for (let i = 0; i < entries.length; i++) {
    pendingLogs.push(entries[i]);
  }
  if (pendingLogs.length > MAX_PENDING_LOGS) {
    pendingLogs.splice(0, pendingLogs.length - MAX_PENDING_LOGS);
  }
  if (logFlushTimer === null) {
    logFlushTimer = setTimeout(flushLogsNow, LOG_FLUSH_INTERVAL_MS);
  }
}

function flushLogsNow() {
  if (logFlushTimer !== null) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  if (pendingLogs.length === 0) return;
  const batch = pendingLogs;
  pendingLogs = [];
  self.postMessage({
    type: 'log-batch',
    logs: batch
  });
}

function updateSessionFields(patch, immediate = false) {
  if (!patch) return;
  let changed = false;
  for (const [key, val] of Object.entries(patch)) {
    if (val !== undefined && sessionState[key] !== val) {
      sessionState[key] = val;
      changed = true;
    }
  }
  if (!changed) return;

  sessionDirty = true;
  if (immediate) {
    flushSessionNow();
  } else if (sessionFlushTimer === null) {
    sessionFlushTimer = setTimeout(flushSessionNow, SESSION_FLUSH_INTERVAL_MS);
  }
}

function resetSessionState(nextInitial = {}) {
  if (sessionFlushTimer !== null) {
    clearTimeout(sessionFlushTimer);
    sessionFlushTimer = null;
  }
  sessionState = { ...nextInitial };
  sessionDirty = false;
  self.postMessage({
    type: 'session-status',
    reset: true,
    session: { ...sessionState }
  });
}

function flushSessionNow() {
  if (sessionFlushTimer !== null) {
    clearTimeout(sessionFlushTimer);
    sessionFlushTimer = null;
  }
  if (!sessionDirty) return;
  sessionDirty = false;
  self.postMessage({
    type: 'session-status',
    reset: false,
    session: { ...sessionState }
  });
}

function extractSessionPatch(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

  const src =
    payload.session && typeof payload.session === 'object'
      ? { ...payload, ...payload.session }
      : payload.status && typeof payload.status === 'object'
        ? { ...payload, ...payload.status }
        : payload;

  const patch = {};
  let hasField = false;

  const device = src.device ?? src.deviceName ?? src.model ?? src.host;
  if (device !== undefined && device !== null) {
    patch.device = String(device);
    hasField = true;
  }

  const ver = src.version ?? src.appVersion ?? src.build;
  const cfg = src.config ?? src.profile ?? src.arch;
  if (ver !== undefined && cfg !== undefined && ver !== null && cfg !== null) {
    const verStr = String(ver);
    const cfgStr = String(cfg);
    patch.version = verStr.includes(cfgStr) ? verStr : `${verStr} · ${cfgStr}`;
    hasField = true;
  } else if (ver !== undefined && ver !== null) {
    patch.version = String(ver);
    hasField = true;
  } else if (cfg !== undefined && cfg !== null) {
    patch.version = String(cfg);
    hasField = true;
  }

  const pid = src.pid ?? src.processId ?? src.targetPid;
  if (pid !== undefined && pid !== null) {
    patch.pid = String(pid);
    hasField = true;
  }

  const baseAddr = formatHexOrString(
    src.baseAddress ?? src.baseAddr ?? src.base ?? src.moduleBase ?? src.imageBase
  );
  if (baseAddr !== undefined) {
    patch.baseAddress = baseAddr;
    hasField = true;
  }

  const gworld = formatHexOrString(
    src.gworld ?? src.gWorld ?? src.GWorld ?? src.uworld ?? src.UWorld ?? src.worldPtr ?? src.worldAddress
  );
  if (gworld !== undefined) {
    patch.gworld = gworld;
    hasField = true;
  }

  const plevel = formatHexOrString(src.plevel ?? src.pLevel ?? src.PLevel ?? src.levelPtr);
  if (plevel !== undefined) {
    patch.plevel = plevel;
    hasField = true;
  }

  const gameState = formatHexOrString(src.gameState ?? src.GameState ?? src.gameStatePtr);
  if (gameState !== undefined) {
    patch.gameState = gameState;
    hasField = true;
  }

  const udid = src.shortUdid ?? src.udid ?? src.UDID;
  if (udid !== undefined && udid !== null) {
    const cleanUdid = String(udid).trim();
    patch.udid =
      cleanUdid.length > 14 ? `${cleanUdid.slice(0, 6)}...${cleanUdid.slice(-6)}` : cleanUdid;
    hasField = true;
  }

  const iosVersion = src.iosVersion ?? src.osVersion ?? src.iOSVersion;
  if (iosVersion !== undefined && iosVersion !== null) {
    patch.iosVersion = String(iosVersion);
    hasField = true;
  }

  const serviceStatus = src.serviceStatus ?? src.agentStatus;
  if (serviceStatus !== undefined && serviceStatus !== null) {
    patch.serviceStatus = String(serviceStatus);
    hasField = true;
  }

  const scene =
    src.scene ??
    src.lobbyStatus ??
    src.lobbyState ??
    src.stageState ??
    src.matchState ??
    src.phase ??
    src.sessionState ??
    (src.type === 'status' && typeof src.state === 'string' ? src.state : undefined);
  if (scene !== undefined && scene !== null) {
    patch.scene = String(scene);
    hasField = true;
  }

  const rawCount =
    src.objectCount ??
    src.entityCount ??
    src.actorCount ??
    src.entitiesCount ??
    (typeof src.actors === 'number' ? src.actors : undefined);
  if (typeof rawCount === 'number' && Number.isFinite(rawCount)) {
    patch.objectCount = Math.max(0, Math.round(rawCount));
    hasField = true;
  } else if (Array.isArray(payload.objects)) {
    patch.objectCount = payload.objects.length;
    hasField = true;
  }

  return hasField ? patch : null;
}

function extractLogs(payload) {
  if (!payload) return [];
  const now = Date.now();
  const rawItems = [];

  if (Array.isArray(payload)) {
    if (payload.length > 0 && (payload[0]?.message || payload[0]?.msg || payload[0]?.text)) {
      rawItems.push(...payload);
    }
  } else if (typeof payload === 'object') {
    if (Array.isArray(payload.logs)) {
      rawItems.push(...payload.logs);
    }
    if (payload.log && typeof payload.log === 'object') {
      rawItems.push(payload.log);
    } else if (typeof payload.log === 'string') {
      rawItems.push({ message: payload.log, level: payload.level, tag: payload.tag });
    }
    if (
      payload.type === 'log' ||
      payload.type === 'diagnostic-log' ||
      (!payload.objects && (payload.message !== undefined || payload.msg !== undefined || payload.text !== undefined))
    ) {
      rawItems.push(payload);
    }
  }

  const normalized = [];
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (typeof item === 'string') {
      normalized.push({
        timestamp: now,
        level: normalizeLogLevel(null, item),
        tag: 'EXT',
        message: item
      });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const message = item.message ?? item.msg ?? item.text ?? item.detail;
    if (message === undefined || message === null || String(message).trim() === '') continue;

    normalized.push({
      timestamp: Number(item.timestamp ?? item.ts ?? item.time) || now,
      level: normalizeLogLevel(item.level ?? item.severity ?? item.status, message),
      tag: String(item.tag ?? item.module ?? item.stage ?? item.category ?? 'DIAG').toUpperCase(),
      message: String(message)
    });
  }

  return normalized;
}

function isCoordinateFramePacket(parsed) {
  if (!parsed) return false;
  if (Array.isArray(parsed)) {
    // Mảng tọa độ nếu rỗng hoặc phần tử đầu không phải bản tin log thuần
    return parsed.length === 0 || (parsed[0]?.x !== undefined && parsed[0]?.y !== undefined);
  }
  return Array.isArray(parsed.objects) || parsed.type === 'frame';
}

function createMockEntity(index) {
  const idNum = nextEntitySeq++;
  const angle = Math.random() * Math.PI * 2;
  const speed = 0.06 + Math.random() * 0.14;
  const distance = 12 + Math.random() * 180;
  const scale = Math.max(0.45, Math.min(1.25, 90 / (distance + 40)));
  const w = 0.032 * scale;
  const h = 0.072 * scale;

  return {
    id: `OBJ-${String(idNum).padStart(3, '0')}`,
    label: `Unit ${idNum}`,
    x: 0.08 + Math.random() * 0.84,
    y: 0.10 + Math.random() * 0.80,
    w,
    h,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    heading: angle,
    distance: Math.round(distance * 10) / 10,
    status: STATUS_POOL[index % STATUS_POOL.length]
  };
}

function syncEntityCount(desiredCount) {
  while (entities.length < desiredCount) {
    entities.push(createMockEntity(entities.length));
  }
  if (entities.length > desiredCount) {
    entities.length = desiredCount;
  }
}

function stepMockSimulation(now) {
  const dt = Math.min(0.1, Math.max(0.001, (now - lastTickTime) / 1000));
  lastTickTime = now;

  let desiredCount = config.targetCount;
  if (config.pattern === 'fluctuate') {
    const wave = (Math.sin(now * 0.0022) + 1) * 0.5;
    const jitter = Math.floor((Math.random() - 0.5) * 8);
    desiredCount = Math.max(1, Math.round(config.targetCount * (0.15 + wave * 1.2) + jitter));
  }

  syncEntityCount(desiredCount);

  const speedMultiplier = config.pattern === 'burst' ? 2.6 : 1.0;
  const objectsPayload = new Array(entities.length);

  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    e.x += e.vx * dt * speedMultiplier;
    e.y += e.vy * dt * speedMultiplier;

    const halfW = e.w * 0.5;
    const halfH = e.h * 0.5;
    if (e.x < halfW + 0.02) {
      e.x = halfW + 0.02;
      e.vx = Math.abs(e.vx);
    } else if (e.x > 0.98 - halfW) {
      e.x = 0.98 - halfW;
      e.vx = -Math.abs(e.vx);
    }

    if (e.y < halfH + 0.04) {
      e.y = halfH + 0.04;
      e.vy = Math.abs(e.vy);
    } else if (e.y > 0.96 - halfH) {
      e.y = 0.96 - halfH;
      e.vy = -Math.abs(e.vy);
    }

    if (Math.random() < 0.04) {
      const deltaAngle = (Math.random() - 0.5) * 0.45;
      const speed = Math.hypot(e.vx, e.vy);
      const newAngle = Math.atan2(e.vy, e.vx) + deltaAngle;
      e.vx = Math.cos(newAngle) * speed;
      e.vy = Math.sin(newAngle) * speed;
    }

    e.heading = Math.atan2(e.vy, e.vx);

    e.distance = Math.max(5, Math.min(300, e.distance + Math.sin(now * 0.001 + i) * 0.15));
    if (e.distance < 35) {
      e.status = 'alert';
    } else if (Math.hypot(e.vx, e.vy) * speedMultiplier > 0.15) {
      e.status = 'moving';
    } else {
      e.status = 'normal';
    }

    objectsPayload[i] = {
      id: e.id,
      label: e.label,
      x: e.x,
      y: e.y,
      w: e.w,
      h: e.h,
      heading: e.heading,
      distance: Math.round(e.distance * 10) / 10,
      status: e.status
    };
  }

  updateSessionFields({ objectCount: objectsPayload.length });

  emitFrame({
    source: 'mock',
    timestamp: Date.now(),
    workerPerfNow: performance.now(),
    objects: objectsPayload
  });
}

function normalizeExternalFrame(rawFrame) {
  const nowEpoch = Date.now();
  const list = Array.isArray(rawFrame.objects)
    ? rawFrame.objects
    : Array.isArray(rawFrame)
      ? rawFrame
      : [];

  const stageW = Number(rawFrame.stageWidth) || 0;
  const stageH = Number(rawFrame.stageHeight) || 0;
  const usePixelScale = stageW > 1 && stageH > 1;

  const normalized = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const item = list[i] || {};
    const rawX = Number(item.x) || 0;
    const rawY = Number(item.y) || 0;
    const rawW = Number(item.w ?? item.width) || (usePixelScale ? 48 : 0.04);
    const rawH = Number(item.h ?? item.height) || (usePixelScale ? 96 : 0.08);

    normalized[i] = {
      id: String(item.id ?? `EXT-${i + 1}`),
      label: String(item.label ?? item.name ?? item.id ?? `Obj ${i + 1}`),
      x: usePixelScale ? rawX / stageW : rawX,
      y: usePixelScale ? rawY / stageH : rawY,
      w: usePixelScale ? rawW / stageW : rawW,
      h: usePixelScale ? rawH / stageH : rawH,
      heading: typeof item.heading === 'number' ? item.heading : null,
      distance: typeof item.distance === 'number' ? Math.round(item.distance * 10) / 10 : null,
      status: item.status || 'normal'
    };
  }

  return {
    source: 'external',
    timestamp: Number(rawFrame.timestamp) || Number(rawFrame.hostReceivedAt) || nowEpoch,
    hostReceivedAt: Number(rawFrame.hostReceivedAt) || nowEpoch,
    workerPerfNow: performance.now(),
    objects: normalized
  };
}

function emitFrame(frame) {
  packetCounter++;
  const now = performance.now();
  const elapsed = now - lastRateMeasureTime;
  if (elapsed >= 500) {
    measuredHz = Math.round((packetCounter * 1000) / elapsed);
    packetCounter = 0;
    lastRateMeasureTime = now;
  }

  self.postMessage({
    type: 'frame',
    measuredHz,
    frame
  });
}

function stopMockLoop() {
  if (mockTimer !== null) {
    clearInterval(mockTimer);
    mockTimer = null;
  }
}

function startMockLoop() {
  stopMockLoop();
  lastTickTime = performance.now();
  const intervalMs = Math.max(4, Math.round(1000 / Math.max(1, config.hz)));
  mockTimer = setInterval(() => {
    stepMockSimulation(performance.now());
  }, intervalMs);
}

function closeExternalSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close();
    } catch {}
    ws = null;
  }
}

function connectExternalSocket() {
  closeExternalSocket();

  try {
    ws = new WebSocket(config.wsUrl);
  } catch (err) {
    self.postMessage({ type: 'ws-status', status: 'error', detail: err.message });
    enqueueLog({
      timestamp: Date.now(),
      level: 'error',
      tag: 'NET',
      message: `Không thể khởi tạo kết nối WebSocket: ${err.message}`
    });
    scheduleReconnect();
    return;
  }

  self.postMessage({ type: 'ws-status', status: 'connecting', detail: config.wsUrl });

  ws.onopen = () => {
    self.postMessage({ type: 'ws-status', status: 'connected', detail: config.wsUrl });
    enqueueLog({
      timestamp: Date.now(),
      level: 'ok',
      tag: 'NET',
      message: 'Đã kết nối Ingest Server cục bộ — sẵn sàng nhận Frame / Status / Log'
    });
  };

  ws.onmessage = (event) => {
    if (config.source !== 'external') return;
    try {
      const parsed = JSON.parse(event.data);

      // Đồng bộ trạng thái khởi tạo được lưu đệm từ Ingest Server
      if (parsed && parsed.type === 'init-state') {
        const patch = extractSessionPatch(parsed.session);
        if (patch) {
          updateSessionFields(patch, true);
        }
        if (Array.isArray(parsed.logs) && parsed.logs.length > 0) {
          enqueueLogs(parsed.logs);
          flushLogsNow();
        }
        return;
      }

      const logs = extractLogs(parsed);
      if (logs.length > 0) {
        enqueueLogs(logs);
      }

      const sessionPatch = extractSessionPatch(parsed);
      if (sessionPatch) {
        updateSessionFields(sessionPatch);
      }

      if (isCoordinateFramePacket(parsed)) {
        const frame = normalizeExternalFrame(parsed);
        emitFrame(frame);
      }
    } catch {
      enqueueLog({
        timestamp: Date.now(),
        level: 'warn',
        tag: 'PARSE',
        message: 'Bỏ qua một gói tin không đúng định dạng JSON'
      });
    }
  };

  ws.onclose = () => {
    self.postMessage({ type: 'ws-status', status: 'disconnected' });
    if (config.source === 'external') {
      enqueueLog({
        timestamp: Date.now(),
        level: 'warn',
        tag: 'NET',
        message: 'Mất kết nối tới Ingest Server — tự động thử kết nối lại sau 1.5s...'
      });
      scheduleReconnect();
    }
  };

  ws.onerror = () => {
    self.postMessage({ type: 'ws-status', status: 'error' });
  };
}

function scheduleReconnect() {
  if (reconnectTimer || config.source !== 'external') return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (config.source === 'external') {
      connectExternalSocket();
    }
  }, 1500);
}

function initMockDiagnostics() {
  const now = Date.now();
  resetSessionState({
    device: 'macOS Sim Host',
    version: `Mock ${config.hz}Hz · ARM64`,
    pid: 'SIM-1024',
    baseAddress: '0x100000000',
    gworld: '0x2800A4000',
    scene: PATTERN_LABELS[config.pattern] || config.pattern,
    objectCount: config.targetCount
  });

  enqueueLogs([
    {
      timestamp: now,
      level: 'ok',
      tag: 'SERVICE',
      message: 'Khởi động luồng Telemetry Mock trong Web Worker riêng biệt'
    },
    {
      timestamp: now + 1,
      level: 'ok',
      tag: 'SESSION',
      message: `Gắn phiên mô phỏng PID=SIM-1024 · Base=0x100000000 · GWorld=0x2800A4000 (${config.hz}Hz)`
    }
  ]);
  flushLogsNow();
}

function emitDiagnosticSampleSequence() {
  const now = Date.now();
  enqueueLogs([
    {
      timestamp: now,
      level: 'ok',
      tag: 'SERVICE',
      message: 'Khởi tạo dịch vụ thu thập chẩn đoán (Diagnostic Daemon Ready)'
    },
    {
      timestamp: now + 2,
      level: 'ok',
      tag: 'PID',
      message: `Xác nhận tiến trình mục tiêu PID=${sessionState.pid || '4821'} — quyền đọc hợp lệ`
    },
    {
      timestamp: now + 4,
      level: 'warn',
      tag: 'GWORLD',
      message: 'Con trỏ GWorld đang chuyển cảnh (Sảnh chờ -> Đang tải bản đồ), thử đồng bộ lại...'
    },
    {
      timestamp: now + 6,
      level: 'error',
      tag: 'MEM',
      message: 'Đọc thất bại 1 cụm Actor tạm thời tại offset +0x1A8 (con trỏ null — đã bỏ qua an toàn)'
    },
    {
      timestamp: now + 8,
      level: 'ok',
      tag: 'GWORLD',
      message: `Đồng bộ thành công Base=${sessionState.baseAddress || '0x104820000'} · GWorld=${sessionState.gworld || '0x281C94E00'}`
    }
  ]);
  flushLogsNow();
}

function applyMode() {
  packetCounter = 0;
  measuredHz = 0;
  lastRateMeasureTime = performance.now();

  if (config.source === 'mock') {
    closeExternalSocket();
    self.postMessage({ type: 'ws-status', status: 'mock-active' });
    initMockDiagnostics();
    startMockLoop();
  } else {
    stopMockLoop();
    resetSessionState({});
    enqueueLog({
      timestamp: Date.now(),
      level: 'ok',
      tag: 'SOURCE',
      message: 'Chuyển sang chế độ Local WS / HTTP — đang lắng nghe bản tin từ nguồn ngoài'
    });
    flushLogsNow();
    connectExternalSocket();
  }
}

self.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type === 'configure') {
    const prevSource = config.source;
    const prevHz = config.hz;
    const prevPattern = config.pattern;
    const prevWsUrl = config.wsUrl;

    config = { ...config, ...msg.config };

    if (config.source !== prevSource || (config.source === 'external' && config.wsUrl !== prevWsUrl)) {
      applyMode();
    } else if (config.source === 'mock') {
      if (config.hz !== prevHz) {
        startMockLoop();
      }
      if (config.hz !== prevHz || config.pattern !== prevPattern) {
        updateSessionFields({
          version: `Mock ${config.hz}Hz · ARM64`,
          scene: PATTERN_LABELS[config.pattern] || config.pattern
        });
        enqueueLog({
          timestamp: Date.now(),
          level: config.pattern === 'fluctuate' ? 'warn' : 'ok',
          tag: 'CONFIG',
          message: `Cập nhật cấu hình Mock: ${config.hz}Hz · Kịch bản "${PATTERN_LABELS[config.pattern] || config.pattern}"`
        });
      }
    }
  } else if (msg.type === 'start') {
    if (msg.config) {
      config = { ...config, ...msg.config };
    }
    syncEntityCount(config.targetCount);
    applyMode();
  } else if (msg.type === 'clear-logs') {
    pendingLogs = [];
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send('{"type":"clear-logs"}');
      } catch {}
    }
  } else if (msg.type === 'emit-sample-logs') {
    emitDiagnosticSampleSequence();
  }
};
