import { StageCanvasRenderer } from './canvasRenderer.js';

const canvas = document.getElementById('stageCanvas');
const renderer = new StageCanvasRenderer(canvas);

// Các phần tử Stage & USB Screen Mirror
const elStageContainer = document.getElementById('stageContainer');
const elStageViewport = document.getElementById('stageViewport');
const elVideo = document.getElementById('iosScreenVideo');
const elMirrorResBadge = document.getElementById('mirrorResolutionBadge');
const elVideoDeviceSelect = document.getElementById('videoDeviceSelect');
const btnRefreshVideo = document.getElementById('btnRefreshVideo');
const btnToggleMirror = document.getElementById('btnToggleMirror');
const elMirrorStatusText = document.getElementById('mirrorStatusText');

// Các phần tử hiển thị chỉ số HUD
const elFps = document.getElementById('metricFps');
const elHz = document.getElementById('metricHz');
const elLatency = document.getElementById('metricLatency');
const elFrameTime = document.getElementById('metricFrameTime');
const elObjects = document.getElementById('metricObjects');
const elBadge = document.getElementById('activeSourceBadge');
const elDot = document.getElementById('streamStatusDot');
const elWsStatus = document.getElementById('wsConnectionStatus');
const elStageHint = document.getElementById('stageHint');
const elMockSection = document.getElementById('mockControlsSection');

// Các phần tử Handshake Gate
const elGateBox = document.getElementById('gateStatusBox');
const elGateBadge = document.getElementById('gateStatusBadge');
const elGateReason = document.getElementById('gateStatusReason');
const btnVerifyHandshake = document.getElementById('btnVerifyHandshake');
const btnToggleAgentStream = document.getElementById('btnToggleAgentStream');

// Các phần tử Badge Trạng thái Thiết bị & Phiên
const sessionEls = {
  device: document.getElementById('sessionDevice'),
  udid: document.getElementById('sessionUdid'),
  iosVersion: document.getElementById('sessionIosVersion'),
  serviceStatus: document.getElementById('sessionServiceStatus'),
  version: document.getElementById('sessionVersion'),
  pid: document.getElementById('sessionPid'),
  baseAddress: document.getElementById('sessionBaseAddr'),
  gworld: document.getElementById('sessionGWorld'),
  plevel: document.getElementById('sessionPLevel'),
  gameState: document.getElementById('sessionGameState'),
  scene: document.getElementById('sessionScene'),
  objectCount: document.getElementById('sessionEntities')
};

// Các phần tử Live Diagnostic Log
const elDiagnosticDock = document.getElementById('diagnosticDock');
const elLogViewport = document.getElementById('logViewport');
const elLogList = document.getElementById('logList');
const elLogEmpty = document.getElementById('logEmptyState');
const elCountAll = document.getElementById('logCountAll');
const elCountOk = document.getElementById('logCountOk');
const elCountWarn = document.getElementById('logCountWarn');
const elCountError = document.getElementById('logCountError');
const btnAutoScroll = document.getElementById('btnAutoScroll');
const btnCopyLogs = document.getElementById('btnCopyLogs');
const btnClearLogs = document.getElementById('btnClearLogs');
const btnToggleDock = document.getElementById('btnToggleDock');

// Cấu hình nguồn dữ liệu hiện tại
const streamState = {
  source: 'usb-agent', // 'usb-agent' | 'external' | 'mock'
  hz: 60,
  targetCount: 30,
  pattern: 'patrol',
  wsUrl: 'ws://127.0.0.1:8765?role=viewer'
};

// Trạng thái USB Agent Gate & Video Mirror
let agentState = {
  usbConnected: false,
  device: null,
  serviceStatus: 'DISCONNECTED',
  canStartTelemetry: false,
  streaming: false,
  reason: 'Chưa kết nối thiết bị iOS qua USB'
};
let activeMediaStream = null;
let mirrorAspectRatio = null;

// Biến đo đạc hiệu năng Render & Độ trễ dữ liệu
let latestDataHz = 0;
let latestLatencyMs = 0;
let lastFramePerf = performance.now();
let fpsFrameCount = 0;
let lastHudUpdatePerf = performance.now();
let smoothedFrameCostMs = 0;
let renderedObjectCount = 0;

// Quản lý bộ đệm & render DOM theo lô cho Live Diagnostic Log
const MAX_STORED_LOGS = 400;
const MAX_DOM_LOG_ROWS = 220;
const LOG_DOM_FLUSH_MS = 90;

const logStore = [];
const logCounts = { all: 0, ok: 0, warn: 0, error: 0 };
let pendingDomLogs = [];
let logDomFlushTimer = null;
let activeLogFilter = 'all';
let autoScrollEnabled = true;
let programmaticScroll = false;

const LEVEL_DISPLAY = {
  ok: { text: '[OK]', pillClass: 'pill-ok', rowClass: 'level-ok' },
  warn: { text: '[CẢNH BÁO]', pillClass: 'pill-warn', rowClass: 'level-warn' },
  error: { text: '[LỖI]', pillClass: 'pill-error', rowClass: 'level-error' }
};

const renderedSessionCache = {
  device: '--',
  udid: '--',
  iosVersion: '--',
  serviceStatus: 'Chưa kết nối',
  version: '--',
  pid: '--',
  baseAddress: '--',
  gworld: '--',
  plevel: '--',
  gameState: '--',
  scene: '--',
  objectCount: '0'
};

function formatLogTimestamp(epochMs) {
  const d = new Date(epochMs || Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `[${hh}:${mm}:${ss}]`;
}

function createLogRowElement(entry) {
  const lvl = LEVEL_DISPLAY[entry.level] ? entry.level : 'ok';
  const meta = LEVEL_DISPLAY[lvl];

  const row = document.createElement('div');
  row.className = `log-row ${meta.rowClass}`;

  const timeSpan = document.createElement('span');
  timeSpan.className = 'log-time';
  timeSpan.textContent = formatLogTimestamp(entry.timestamp);

  const levelSpan = document.createElement('span');
  levelSpan.className = `log-level-pill ${meta.pillClass}`;
  levelSpan.textContent = meta.text;

  const tagSpan = document.createElement('span');
  tagSpan.className = 'log-tag';
  tagSpan.textContent = `[${entry.tag || 'DIAG'}]`;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'log-msg';
  msgSpan.textContent = entry.message;

  row.append(timeSpan, levelSpan, tagSpan, msgSpan);
  return row;
}

function syncLogCountersDOM() {
  elCountAll.textContent = String(logCounts.all);
  elCountOk.textContent = String(logCounts.ok);
  elCountWarn.textContent = String(logCounts.warn);
  elCountError.textContent = String(logCounts.error);
}

function syncEmptyStateDOM() {
  const isEmpty = elLogList.childElementCount === 0;
  elLogEmpty.style.display = isEmpty ? 'block' : 'none';
}

function scrollToBottomIfEnabled() {
  if (!autoScrollEnabled || elDiagnosticDock.classList.contains('collapsed')) return;
  programmaticScroll = true;
  elLogViewport.scrollTop = elLogViewport.scrollHeight;
  requestAnimationFrame(() => {
    programmaticScroll = false;
  });
}

function setAutoScrollState(enabled) {
  autoScrollEnabled = Boolean(enabled);
  btnAutoScroll.classList.toggle('active', autoScrollEnabled);
  btnAutoScroll.textContent = autoScrollEnabled ? 'Tự cuộn: BẬT' : 'Tự cuộn: TẠM DỪNG';
  if (autoScrollEnabled) {
    scrollToBottomIfEnabled();
  }
}

function rebuildLogListDOM() {
  if (logDomFlushTimer !== null) {
    clearTimeout(logDomFlushTimer);
    logDomFlushTimer = null;
  }
  pendingDomLogs = [];

  const matched =
    activeLogFilter === 'all'
      ? logStore
      : logStore.filter((item) => item.level === activeLogFilter);

  const slice = matched.slice(-MAX_DOM_LOG_ROWS);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < slice.length; i++) {
    frag.appendChild(createLogRowElement(slice[i]));
  }

  elLogList.replaceChildren(frag);
  syncLogCountersDOM();
  syncEmptyStateDOM();
  scrollToBottomIfEnabled();
}

function flushPendingLogsToDOM() {
  logDomFlushTimer = null;
  if (pendingDomLogs.length === 0) return;

  const batch = pendingDomLogs;
  pendingDomLogs = [];

  const frag = document.createDocumentFragment();
  let appendedCount = 0;

  for (let i = 0; i < batch.length; i++) {
    const entry = batch[i];
    if (activeLogFilter === 'all' || entry.level === activeLogFilter) {
      frag.appendChild(createLogRowElement(entry));
      appendedCount++;
    }
  }

  if (appendedCount > 0) {
    elLogList.appendChild(frag);
    while (elLogList.childElementCount > MAX_DOM_LOG_ROWS) {
      elLogList.firstElementChild.remove();
    }
    syncEmptyStateDOM();
    scrollToBottomIfEnabled();
  }

  syncLogCountersDOM();
}

function ingestLogBatch(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;

  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    const lvl = LEVEL_DISPLAY[item.level] ? item.level : 'ok';
    const normalized = {
      timestamp: item.timestamp || Date.now(),
      level: lvl,
      tag: item.tag || 'DIAG',
      message: item.message || ''
    };
    logStore.push(normalized);
    pendingDomLogs.push(normalized);
    logCounts.all++;
    logCounts[lvl]++;
  }

  if (logStore.length > MAX_STORED_LOGS) {
    const removed = logStore.splice(0, logStore.length - MAX_STORED_LOGS);
    for (let i = 0; i < removed.length; i++) {
      logCounts.all = Math.max(0, logCounts.all - 1);
      logCounts[removed[i].level] = Math.max(0, logCounts[removed[i].level] - 1);
    }
  }

  if (pendingDomLogs.length > MAX_DOM_LOG_ROWS) {
    pendingDomLogs.splice(0, pendingDomLogs.length - MAX_DOM_LOG_ROWS);
  }

  if (logDomFlushTimer === null) {
    logDomFlushTimer = setTimeout(flushPendingLogsToDOM, LOG_DOM_FLUSH_MS);
  }
}

function clearAllLogs() {
  if (logDomFlushTimer !== null) {
    clearTimeout(logDomFlushTimer);
    logDomFlushTimer = null;
  }
  logStore.length = 0;
  pendingDomLogs.length = 0;
  logCounts.all = 0;
  logCounts.ok = 0;
  logCounts.warn = 0;
  logCounts.error = 0;

  elLogList.replaceChildren();
  syncLogCountersDOM();
  syncEmptyStateDOM();
  worker.postMessage({ type: 'clear-logs' });
}

async function copyAllLogs() {
  if (logStore.length === 0) return;
  const lines = logStore.map((item) => {
    const meta = LEVEL_DISPLAY[item.level] || LEVEL_DISPLAY.ok;
    return `${formatLogTimestamp(item.timestamp)} ${meta.text} [${item.tag}] ${item.message}`;
  });
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    const prev = btnCopyLogs.textContent;
    btnCopyLogs.textContent = 'Đã chép!';
    setTimeout(() => {
      btnCopyLogs.textContent = prev;
    }, 1200);
  } catch {}
}

function setBadgeValue(key, rawValue, fallback = '--') {
  const el = sessionEls[key];
  if (!el) return;

  const isEmpty = rawValue === undefined || rawValue === null || String(rawValue).trim() === '';
  const text = isEmpty ? fallback : String(rawValue);

  if (renderedSessionCache[key] !== text) {
    renderedSessionCache[key] = text;
    el.textContent = text;
    el.title = text;
    if (key !== 'objectCount') {
      el.classList.toggle('is-empty', isEmpty);
    }
  }
}

function applySessionStatus(session = {}, reset = false) {
  if (reset) {
    setBadgeValue('device', session.device, '--');
    setBadgeValue('udid', session.udid, '--');
    setBadgeValue('iosVersion', session.iosVersion, '--');
    setBadgeValue('serviceStatus', session.serviceStatus, 'Chưa kết nối');
    setBadgeValue('version', session.version, '--');
    setBadgeValue('pid', session.pid, '--');
    setBadgeValue('baseAddress', session.baseAddress, '--');
    setBadgeValue('gworld', session.gworld, '--');
    setBadgeValue('plevel', session.plevel, '--');
    setBadgeValue('gameState', session.gameState, '--');
    setBadgeValue('scene', session.scene, '--');
    setBadgeValue('objectCount', session.objectCount ?? 0, '0');
    return;
  }

  for (const key of Object.keys(sessionEls)) {
    if (key in session) {
      const fallback = key === 'objectCount' ? '0' : key === 'serviceStatus' ? 'Chưa kết nối' : '--';
      setBadgeValue(key, session[key], fallback);
    }
  }
}

// Đồng bộ tỷ lệ khung hình Video <-> Canvas Overlay (tự động khi xoay ngang/dọc)
function syncStageViewportAspect() {
  if (!mirrorAspectRatio || !activeMediaStream) {
    elStageViewport.style.width = '100%';
    elStageViewport.style.height = '100%';
    return;
  }

  const rect = elStageContainer.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const containerRatio = rect.width / rect.height;
  let targetW = rect.width;
  let targetH = rect.height;

  if (containerRatio > mirrorAspectRatio) {
    targetH = rect.height;
    targetW = Math.round(targetH * mirrorAspectRatio);
  } else {
    targetW = rect.width;
    targetH = Math.round(targetW / mirrorAspectRatio);
  }

  elStageViewport.style.width = `${Math.max(1, targetW)}px`;
  elStageViewport.style.height = `${Math.max(1, targetH)}px`;
}

function updateMirrorResolutionIndicator() {
  const vw = elVideo.videoWidth;
  const vh = elVideo.videoHeight;
  if (!activeMediaStream || !vw || !vh) {
    mirrorAspectRatio = null;
    elMirrorResBadge.style.display = 'none';
    syncStageViewportAspect();
    return;
  }

  mirrorAspectRatio = vw / vh;
  const orientation = vw > vh ? 'Ngang' : 'Dọc';
  elMirrorResBadge.textContent = `USB Mirror: ${vw}×${vh} · ${orientation}`;
  elMirrorResBadge.style.display = 'block';
  syncStageViewportAspect();
}

async function refreshVideoDevices() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
    return;
  }
  try {
    if (window.hostBridge?.requestCameraAccess) {
      await window.hostBridge.requestCameraAccess();
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput');

    const prevValue = elVideoDeviceSelect.value;
    elVideoDeviceSelect.innerHTML = '';

    if (videoInputs.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '-- Không tìm thấy thiết bị Video --';
      elVideoDeviceSelect.appendChild(opt);
      return;
    }

    let preferredId = '';
    videoInputs.forEach((dev, idx) => {
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Video Device #${idx + 1}`;
      elVideoDeviceSelect.appendChild(opt);

      if (!preferredId && /iphone|ipad|ios/i.test(dev.label || '')) {
        preferredId = dev.deviceId;
      }
    });

    if (prevValue && videoInputs.some((d) => d.deviceId === prevValue)) {
      elVideoDeviceSelect.value = prevValue;
    } else if (preferredId) {
      elVideoDeviceSelect.value = preferredId;
    }
  } catch (err) {
    ingestLogBatch([
      {
        timestamp: Date.now(),
        level: 'warn',
        tag: 'MIRROR',
        message: `Không thể liệt kê thiết bị Video: ${err.message}`
      }
    ]);
  }
}

function stopScreenMirror() {
  if (activeMediaStream) {
    activeMediaStream.getTracks().forEach((t) => t.stop());
    activeMediaStream = null;
  }
  elVideo.srcObject = null;
  elVideo.classList.remove('active');
  renderer.setMirrorActive(false);
  btnToggleMirror.classList.remove('active');
  btnToggleMirror.textContent = 'Bật chiếu màn hình';
  elMirrorStatusText.textContent = 'Đã tắt lớp nền video USB.';
  updateMirrorResolutionIndicator();
}

async function startScreenMirror() {
  await refreshVideoDevices();
  const deviceId = elVideoDeviceSelect.value;
  if (!deviceId) {
    elMirrorStatusText.textContent = 'Chưa có thiết bị Video iOS nào khả dụng qua AVFoundation.';
    ingestLogBatch([
      {
        timestamp: Date.now(),
        level: 'warn',
        tag: 'MIRROR',
        message: 'Không tìm thấy nguồn Video iPhone qua AVFoundation/USB'
      }
    ]);
    return;
  }

  stopScreenMirror();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        deviceId: { exact: deviceId },
        frameRate: { ideal: 60 }
      }
    });

    activeMediaStream = stream;
    elVideo.srcObject = stream;
    elVideo.classList.add('active');
    renderer.setMirrorActive(true);

    btnToggleMirror.classList.add('active');
    btnToggleMirror.textContent = 'Tắt chiếu màn hình';
    const label = elVideoDeviceSelect.selectedOptions[0]?.textContent || 'iOS USB Video';
    elMirrorStatusText.textContent = `Đang chiếu trực tiếp: ${label}`;

    ingestLogBatch([
      {
        timestamp: Date.now(),
        level: 'ok',
        tag: 'MIRROR',
        message: `Đã bật lớp chiếu màn hình USB (${label})`
      }
    ]);

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.addEventListener('ended', () => {
        stopScreenMirror();
        ingestLogBatch([
          {
            timestamp: Date.now(),
            level: 'warn',
            tag: 'MIRROR',
            message: 'Luồng chiếu màn hình USB đã ngắt'
          }
        ]);
      });
    }
  } catch (err) {
    stopScreenMirror();
    elMirrorStatusText.textContent = `Lỗi mở luồng video: ${err.message}`;
    ingestLogBatch([
      {
        timestamp: Date.now(),
        level: 'error',
        tag: 'MIRROR',
        message: `Không thể mở luồng chiếu màn hình USB: ${err.message}`
      }
    ]);
  }
}

// Cập nhật UI Handshake Gate & Badge thiết bị
function applyAgentStateUI(state) {
  if (!state) return;
  agentState = state;

  // Cập nhật các badge thiết bị USB
  if (state.device) {
    setBadgeValue('device', state.device.name);
    setBadgeValue('udid', state.device.shortUdid || state.device.udid);
    setBadgeValue('iosVersion', state.device.iosVersion);
  } else if (streamState.source === 'usb-agent') {
    setBadgeValue('device', '--');
    setBadgeValue('udid', '--');
    setBadgeValue('iosVersion', '--');
  }

  const serviceBadgeEl = sessionEls.serviceStatus;
  if (state.serviceStatus === 'VERIFIED') {
    setBadgeValue('serviceStatus', 'Đã xác nhận');
    serviceBadgeEl.className = 'sb-value accent-green';
    elGateBox.className = 'gate-status-box is-verified';
    elGateBadge.textContent = 'ĐÃ XÁC NHẬN';
  } else if (state.serviceStatus === 'CHECKING') {
    setBadgeValue('serviceStatus', 'Đang kiểm tra...');
    serviceBadgeEl.className = 'sb-value accent-amber';
    elGateBox.className = 'gate-status-box is-checking';
    elGateBadge.textContent = 'ĐANG KIỂM TRA';
  } else if (state.serviceStatus === 'INVALID') {
    setBadgeValue('serviceStatus', 'Không hợp lệ');
    serviceBadgeEl.className = 'sb-value accent-rose';
    elGateBox.className = 'gate-status-box';
    elGateBadge.textContent = 'KHÔNG HỢP LỆ · ĐÃ KHÓA';
  } else {
    setBadgeValue('serviceStatus', 'Chưa kết nối');
    serviceBadgeEl.className = 'sb-value is-empty';
    elGateBox.className = 'gate-status-box';
    elGateBadge.textContent = 'ĐÃ KHÓA';
  }

  elGateReason.textContent = state.reason || '';

  // Khóa cứng nút kích hoạt nếu chưa vượt qua Handshake Gate
  btnToggleAgentStream.disabled = !state.canStartTelemetry;
  if (state.streaming) {
    btnToggleAgentStream.textContent = 'Dừng luồng Telemetry';
    btnToggleAgentStream.classList.add('streaming');
  } else {
    btnToggleAgentStream.textContent = 'Kích hoạt luồng Telemetry';
    btnToggleAgentStream.classList.remove('streaming');
  }

  if (streamState.source === 'usb-agent') {
    if (!state.canStartTelemetry) {
      renderer.clearAll();
      latestDataHz = 0;
      latestLatencyMs = 0;
      elDot.className = state.serviceStatus === 'CHECKING' ? 'status-dot warn' : 'status-dot err';
      elWsStatus.textContent = state.reason;
      elStageHint.textContent = `Đã khóa luồng Telemetry • ${state.reason}`;
    } else if (state.streaming) {
      elDot.className = 'status-dot';
      elWsStatus.textContent = 'Đang nhận dữ liệu Telemetry trực tiếp từ iOS Agent';
      elStageHint.textContent = `USB Agent đang hoạt động (${state.agentVersion || 'v1'})`;
    } else {
      elDot.className = 'status-dot';
      elWsStatus.textContent = 'Handshake hợp lệ — Bấm "Kích hoạt luồng Telemetry" để chạy';
      elStageHint.textContent = 'Thiết bị sẵn sàng • Bấm kích hoạt luồng Telemetry ở bảng điều khiển';
    }
  }
}

// Khởi chạy Web Worker xử lý dữ liệu ngoài luồng giao diện
const worker = new Worker(new URL('./streamWorker.js', import.meta.url));

worker.onmessage = (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'frame') {
    const { frame, measuredHz } = msg;
    if (streamState.source === 'usb-agent' && !agentState.streaming) {
      return;
    }

    latestDataHz = measuredHz;
    const nowEpoch = Date.now();
    const rawDelta = nowEpoch - frame.timestamp;
    if (frame.source === 'mock') {
      latestLatencyMs = Math.max(0.1, performance.now() - frame.workerPerfNow);
    } else if (rawDelta >= 0 && rawDelta < 10000) {
      latestLatencyMs = rawDelta;
    } else if (frame.hostReceivedAt) {
      latestLatencyMs = Math.max(0.1, nowEpoch - frame.hostReceivedAt);
    }

    renderer.ingestSnapshot(frame.objects);
  } else if (msg.type === 'log-batch') {
    ingestLogBatch(msg.logs);
  } else if (msg.type === 'session-status') {
    applySessionStatus(msg.session, msg.reset);
  } else if (msg.type === 'ws-status') {
    updateConnectionStatusUI(msg.status, msg.detail);
  }
};

function updateConnectionStatusUI(status, detail = '') {
  if (streamState.source === 'usb-agent') {
    applyAgentStateUI(agentState);
    return;
  }

  if (status === 'mock-active') {
    elDot.className = 'status-dot';
    elWsStatus.textContent = 'Đang phát dữ liệu giả lập trong Web Worker';
    elStageHint.textContent = 'Chế độ Mock Stream đang hoạt động • Kiểm tra độ mượt & độ trễ';
  } else if (status === 'connected') {
    elDot.className = 'status-dot';
    elWsStatus.textContent = 'Đã kết nối Ingest Server — sẵn sàng nhận Frame / Status / Log';
    elStageHint.textContent = 'Đang lắng nghe dữ liệu qua WebSocket & HTTP POST (/frame | /status | /log)';
  } else if (status === 'connecting') {
    elDot.className = 'status-dot warn';
    elWsStatus.textContent = `Đang kết nối tới ${detail || 'Ingest Server'}...`;
  } else {
    elDot.className = 'status-dot warn';
    elWsStatus.textContent = 'Mất kết nối Ingest Server — tự động thử lại...';
  }
}

function pushWorkerConfig() {
  // Cả usb-agent và external đều nhận bản tin qua IngestServer WebSocket trong Worker
  const workerSource = streamState.source === 'mock' ? 'mock' : 'external';
  worker.postMessage({
    type: 'configure',
    config: {
      ...streamState,
      source: workerSource
    }
  });
}

// Vòng lặp vẽ độc lập theo tần số quét màn hình (60Hz / 120Hz ProMotion)
function animationLoop(now) {
  const dtSeconds = (now - lastFramePerf) / 1000;
  lastFramePerf = now;

  const t0 = performance.now();
  renderedObjectCount = renderer.renderFrame(dtSeconds);
  const renderCost = performance.now() - t0;
  smoothedFrameCostMs = smoothedFrameCostMs * 0.85 + renderCost * 0.15;

  fpsFrameCount++;
  const hudElapsed = now - lastHudUpdatePerf;
  if (hudElapsed >= 250) {
    const fps = Math.round((fpsFrameCount * 1000) / hudElapsed);
    elFps.textContent = String(fps);
    elHz.textContent = `${latestDataHz} Hz`;
    elLatency.textContent = `${latestLatencyMs.toFixed(1)} ms`;
    elFrameTime.textContent = `${smoothedFrameCostMs.toFixed(2)} ms`;
    elObjects.textContent = String(renderedObjectCount);

    fpsFrameCount = 0;
    lastHudUpdatePerf = now;
  }

  requestAnimationFrame(animationLoop);
}

function bindControls() {
  // Chuyển đổi nguồn dữ liệu: USB Agent / Local WS / Mock
  const sourceBtns = document.querySelectorAll('[data-source]');
  sourceBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextSource = btn.dataset.source;
      if (nextSource === streamState.source) return;

      sourceBtns.forEach((b) => b.classList.toggle('active', b === btn));
      streamState.source = nextSource;

      const isMock = nextSource === 'mock';
      elBadge.textContent =
        nextSource === 'usb-agent'
          ? 'USB AGENT GATE'
          : nextSource === 'external'
            ? 'LOCAL WS / HTTP'
            : 'MOCK STREAM';

      elMockSection.style.opacity = isMock ? '1' : '0.45';
      elMockSection.style.pointerEvents = isMock ? 'auto' : 'none';

      renderer.clearAll();
      latestDataHz = 0;
      latestLatencyMs = 0;
      pushWorkerConfig();

      if (nextSource === 'usb-agent') {
        applyAgentStateUI(agentState);
      }
    });
  });

  // Kiểm tra USB & Handshake
  btnVerifyHandshake.addEventListener('click', async () => {
    if (!window.hostBridge?.scanAndVerifyHandshake) return;
    btnVerifyHandshake.disabled = true;
    try {
      const nextState = await window.hostBridge.scanAndVerifyHandshake();
      applyAgentStateUI(nextState);
    } finally {
      btnVerifyHandshake.disabled = false;
    }
  });

  // Kích hoạt / Dừng luồng Telemetry từ iOS Agent
  btnToggleAgentStream.addEventListener('click', async () => {
    if (!window.hostBridge) return;
    if (agentState.streaming) {
      const res = await window.hostBridge.stopAgentStream();
      if (res?.state) applyAgentStateUI(res.state);
      renderer.clearAll();
    } else {
      const res = await window.hostBridge.startAgentStream();
      if (res?.state) applyAgentStateUI(res.state);
    }
  });

  // Điều khiển chiếu màn hình USB (AVFoundation)
  btnRefreshVideo.addEventListener('click', () => {
    refreshVideoDevices();
  });

  btnToggleMirror.addEventListener('click', () => {
    if (activeMediaStream) {
      stopScreenMirror();
    } else {
      startScreenMirror();
    }
  });

  elVideo.addEventListener('loadedmetadata', updateMirrorResolutionIndicator);
  elVideo.addEventListener('resize', updateMirrorResolutionIndicator);

  const stageResizeObserver = new ResizeObserver(() => {
    syncStageViewportAspect();
  });
  stageResizeObserver.observe(elStageContainer);

  // Chọn tần suất Hz (Mock)
  const hzBtns = document.querySelectorAll('[data-hz]');
  const hzLabel = document.getElementById('hzValueLabel');
  hzBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      hzBtns.forEach((b) => b.classList.toggle('active', b === btn));
      streamState.hz = Number(btn.dataset.hz);
      hzLabel.textContent = `${streamState.hz} Hz`;
      pushWorkerConfig();
    });
  });

  // Thanh trượt số lượng đối tượng (Mock)
  const countSlider = document.getElementById('objectCountSlider');
  const countLabel = document.getElementById('countValueLabel');
  countSlider.addEventListener('input', () => {
    streamState.targetCount = Number(countSlider.value);
    countLabel.textContent = String(streamState.targetCount);
    pushWorkerConfig();
  });

  // Chọn kịch bản chuyển động (Mock)
  const patternSelect = document.getElementById('patternSelect');
  patternSelect.addEventListener('change', () => {
    streamState.pattern = patternSelect.value;
    pushWorkerConfig();
  });

  // Bật / tắt các lớp vẽ
  document.querySelectorAll('[data-layer]').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      renderer.setLayer(checkbox.dataset.layer, checkbox.checked);
    });
  });

  // Chọn điểm gốc đường nối
  const originSelect = document.getElementById('originSelect');
  originSelect.addEventListener('change', () => {
    renderer.setOriginMode(originSelect.value);
  });

  // Lọc mức độ Live Diagnostic Log
  const filterBtns = document.querySelectorAll('[data-log-filter]');
  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextFilter = btn.dataset.logFilter;
      if (nextFilter === activeLogFilter) return;
      activeLogFilter = nextFilter;
      filterBtns.forEach((b) => b.classList.toggle('active', b === btn));
      rebuildLogListDOM();
    });
  });

  // Tự cuộn
  btnAutoScroll.addEventListener('click', () => {
    setAutoScrollState(!autoScrollEnabled);
  });

  elLogViewport.addEventListener(
    'scroll',
    () => {
      if (programmaticScroll) return;
      const distanceFromBottom =
        elLogViewport.scrollHeight - elLogViewport.scrollTop - elLogViewport.clientHeight;
      if (distanceFromBottom > 28 && autoScrollEnabled) {
        setAutoScrollState(false);
      } else if (distanceFromBottom <= 8 && !autoScrollEnabled) {
        setAutoScrollState(true);
      }
    },
    { passive: true }
  );

  // Sao chép log & Xóa log
  btnCopyLogs.addEventListener('click', () => {
    copyAllLogs();
  });

  btnClearLogs.addEventListener('click', () => {
    clearAllLogs();
  });

  // Thu gọn / Mở rộng khung log
  btnToggleDock.addEventListener('click', () => {
    const collapsed = elDiagnosticDock.classList.toggle('collapsed');
    btnToggleDock.textContent = collapsed ? 'Mở rộng' : 'Thu gọn';
    if (!collapsed) {
      scrollToBottomIfEnabled();
    }
  });
}

async function initHostBridge() {
  try {
    let info = null;
    if (window.hostBridge && typeof window.hostBridge.getNetworkInfo === 'function') {
      info = await window.hostBridge.getNetworkInfo();
    } else {
      const res = await fetch('/api/network-info');
      if (res.ok) info = await res.json();
    }

    if (info) {
      streamState.wsUrl = `ws://127.0.0.1:${info.port}?role=viewer`;
      const primaryLan =
        info.lanAddresses && info.lanAddresses.length > 0
          ? info.lanAddresses[0].address
          : '127.0.0.1';

      document.getElementById('lanWsEndpoint').textContent = `ws://${primaryLan}:${info.port}`;
      document.getElementById('lanHttpEndpoint').textContent = `http://${primaryLan}:${info.port}/frame`;
      if (info.agentLocalPort) {
        document.getElementById('agentTunnelEndpoint').textContent = `127.0.0.1:${info.agentLocalPort}`;
      }
    }

    if (window.hostBridge) {
      window.hostBridge.onAgentStateChanged((state) => {
        applyAgentStateUI(state);
      });
      window.hostBridge.onDiagnosticLog((entry) => {
        ingestLogBatch([entry]);
      });

      const initialState = await window.hostBridge.getUsbAgentState();
      if (initialState) {
        applyAgentStateUI(initialState);
      }
    }
  } catch {
    // Giữ giá trị mặc định nếu chạy qua trình duyệt tĩnh
  }
}

bindControls();
refreshVideoDevices();
initHostBridge().finally(() => {
  worker.postMessage({
    type: 'start',
    config: {
      ...streamState,
      source: streamState.source === 'mock' ? 'mock' : 'external'
    }
  });
  requestAnimationFrame(animationLoop);
});
