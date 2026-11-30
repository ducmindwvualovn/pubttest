const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer, WebSocket } = require('ws');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        list.push({ name, address: addr.address });
      }
    }
  }
  return list;
}

/**
 * Chuẩn hóa mức độ log về: 'ok' | 'warn' | 'error'
 */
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

/**
 * Trích xuất các trường trạng thái phiên từ bản tin bất kỳ (nếu có)
 */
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

/**
 * Trích xuất danh sách bản tin log từ gói JSON nhận được (nếu có)
 */
function extractLogs(payload, now = Date.now()) {
  if (!payload) return [];

  const rawItems = [];
  if (Array.isArray(payload)) {
    // Mảng log thuần chỉ khi phần tử có message/msg/text (tránh nhầm mảng tọa độ objects)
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

function readRequestBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    let aborted = false;
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > maxBytes) {
        aborted = true;
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!aborted) resolve(body);
    });
    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

const DIAGNOSTIC_HINT_RE =
  /"(?:log|logs|session|status|diagnostic|pid|processId|baseAddress|baseAddr|moduleBase|gworld|gWorld|GWorld|uworld|device|deviceName|version|config|scene|lobbyStatus|lobbyState|matchState|objectCount|entityCount|message|msg)"/;

/**
 * Tạo HTTP + WebSocket Server cục bộ:
 * - Nhận gói JSON từ thiết bị ngoài qua WebSocket (ws://<Mac-IP>:8765)
 * - Hoặc nhận qua HTTP POST:
 *   + /frame  : Khung tọa độ đối tượng (có thể kèm session/logs)
 *   + /status : Bản tin trạng thái phiên (Thiết bị, Version, PID, Base Address, GWorld, Scene, Entities)
 *   + /log    : Bản tin log chẩn đoán đơn lẻ hoặc mảng logs
 * - Phát tiếp (broadcast) tức thời xuống các client hiển thị (UI Worker)
 */
function createIngestServer({ port = 8765, staticDir = null } = {}) {
  return new Promise((resolve, reject) => {
    const viewers = new Set();
    const MAX_RECENT_LOGS = 200;
    let latestSession = {};
    const recentLogs = [];

    function pushRecentLogs(entries) {
      if (!entries || entries.length === 0) return;
      for (let i = 0; i < entries.length; i++) {
        recentLogs.push(entries[i]);
      }
      if (recentLogs.length > MAX_RECENT_LOGS) {
        recentLogs.splice(0, recentLogs.length - MAX_RECENT_LOGS);
      }
    }

    function mergeSession(patch) {
      if (!patch) return;
      latestSession = {
        ...latestSession,
        ...patch,
        updatedAt: Date.now()
      };
    }

    function broadcastRaw(rawBufferOrString, senderWs = null) {
      const payload =
        typeof rawBufferOrString === 'string'
          ? rawBufferOrString
          : rawBufferOrString.toString('utf8');

      for (const client of viewers) {
        if (client !== senderWs && client.readyState === WebSocket.OPEN) {
          // Chống dồn hàng đợi nếu một client bị chậm
          if (client.bufferedAmount < 512 * 1024) {
            client.send(payload);
          }
        }
      }
    }

    function cacheDiagnosticPayload(parsed, now = Date.now()) {
      const sessionPatch = extractSessionPatch(parsed);
      if (sessionPatch) {
        mergeSession(sessionPatch);
      }
      const logs = extractLogs(parsed, now);
      if (logs.length > 0) {
        pushRecentLogs(logs);
      }
    }

    const server = http.createServer(async (req, res) => {
      // Hỗ trợ CORS cho phép test từ công cụ bên ngoài
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const cleanPath = (req.url || '/').split('?')[0];

      // Endpoint kiểm tra trạng thái mạng & cổng nhận
      if (req.method === 'GET' && cleanPath === '/api/network-info') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            port,
            wsUrl: `ws://127.0.0.1:${port}`,
            httpUrl: `http://127.0.0.1:${port}/frame`,
            statusHttpUrl: `http://127.0.0.1:${port}/status`,
            logHttpUrl: `http://127.0.0.1:${port}/log`,
            lanAddresses: getLanAddresses(),
            connectedClients: viewers.size
          })
        );
        return;
      }

      // Endpoint lấy nhanh trạng thái phiên & các dòng log gần nhất
      if (req.method === 'GET' && cleanPath === '/api/session-state') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            session: latestSession,
            logs: recentLogs
          })
        );
        return;
      }

      // Endpoint nhận frame JSON qua HTTP POST từ thiết bị ngoài
      if (req.method === 'POST' && cleanPath === '/frame') {
        try {
          const body = await readRequestBody(req);
          const now = Date.now();
          const parsed = JSON.parse(body);
          if (!parsed.hostReceivedAt) {
            parsed.hostReceivedAt = now;
          }
          cacheDiagnosticPayload(parsed, now);
          broadcastRaw(JSON.stringify(parsed));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch {
          if (!res.writableEnded) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end('{"ok":false,"error":"Invalid JSON"}');
          }
        }
        return;
      }

      // Endpoint nhận bản tin trạng thái phiên (PID, Base Address, GWorld, Device, Scene...)
      if (req.method === 'POST' && (cleanPath === '/status' || cleanPath === '/session')) {
        try {
          const body = await readRequestBody(req, 512 * 1024);
          const now = Date.now();
          const parsed = JSON.parse(body);
          const packet = {
            ...parsed,
            type: parsed.type || 'status',
            hostReceivedAt: parsed.hostReceivedAt || now
          };
          cacheDiagnosticPayload(packet, now);
          broadcastRaw(JSON.stringify(packet));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch {
          if (!res.writableEnded) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end('{"ok":false,"error":"Invalid JSON"}');
          }
        }
        return;
      }

      // Endpoint nhận log chẩn đoán (hỗ trợ JSON đơn, mảng logs hoặc text/plain)
      if (req.method === 'POST' && (cleanPath === '/log' || cleanPath === '/logs')) {
        try {
          const body = await readRequestBody(req, 1024 * 1024);
          const now = Date.now();
          const trimmed = body.trim();
          let packet = null;

          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
              packet = { type: 'logs', logs: parsed, hostReceivedAt: now };
            } else {
              packet = {
                ...parsed,
                type: parsed.type || (Array.isArray(parsed.logs) ? 'logs' : 'log'),
                hostReceivedAt: parsed.hostReceivedAt || now
              };
            }
          } else if (trimmed.length > 0) {
            const lines = trimmed.split(/\r?\n/).filter(Boolean);
            packet = {
              type: 'logs',
              logs: lines.map((line) => ({
                timestamp: now,
                level: normalizeLogLevel(null, line),
                tag: 'HTTP',
                message: line
              })),
              hostReceivedAt: now
            };
          }

          if (!packet) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end('{"ok":false,"error":"Empty log payload"}');
            return;
          }

          cacheDiagnosticPayload(packet, now);
          broadcastRaw(JSON.stringify(packet));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch {
          if (!res.writableEnded) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end('{"ok":false,"error":"Invalid log payload"}');
          }
        }
        return;
      }

      // Phục vụ giao diện tĩnh nếu mở qua trình duyệt để kiểm thử phụ
      if (staticDir && req.method === 'GET') {
        const relPath = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
        const safePath = path.normalize(path.join(staticDir, relPath));

        if (safePath.startsWith(staticDir) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
          const ext = path.extname(safePath);
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          fs.createReadStream(safePath).pipe(res);
          return;
        }
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":"Not found"}');
    });

    const wss = new WebSocketServer({
      server,
      perMessageDeflate: false // Tắt nén để tối ưu độ trễ thấp (sub-millisecond) trên mạng LAN
    });

    wss.on('connection', (ws, req) => {
      const url = req.url || '/';
      const isViewer = url.includes('role=viewer');
      if (isViewer) {
        viewers.add(ws);

        // Đồng bộ trạng thái phiên & log gần nhất nếu nguồn ngoài đã gửi trước khi mở viewer
        if (Object.keys(latestSession).length > 0 || recentLogs.length > 0) {
          ws.send(
            JSON.stringify({
              type: 'init-state',
              session: latestSession,
              logs: recentLogs
            })
          );
        }
      }

      ws.on('message', (data) => {
        const rawStr = typeof data === 'string' ? data : data.toString('utf8');

        if (isViewer) {
          // Lệnh quản trị nhẹ từ giao diện (ví dụ xóa bộ nhớ đệm log trên server)
          if (rawStr.includes('"clear-logs"')) {
            try {
              const cmd = JSON.parse(rawStr);
              if (cmd && cmd.type === 'clear-logs') {
                recentLogs.length = 0;
              }
            } catch {}
          }
          return;
        }

        const trimmedStart = rawStr.trimStart();
        if (trimmedStart.length > 0 && !trimmedStart.startsWith('{') && !trimmedStart.startsWith('[')) {
          // Nếu là chuỗi text thuần gửi qua WS, gói lại thành bản tin log để viewer hiển thị được
          const trimmed = trimmedStart.trimEnd();
          const now = Date.now();
          const fallbackPacket = {
            type: 'log',
            timestamp: now,
            level: normalizeLogLevel(null, trimmed),
            tag: 'WS',
            message: trimmed,
            hostReceivedAt: now
          };
          cacheDiagnosticPayload(fallbackPacket, now);
          broadcastRaw(JSON.stringify(fallbackPacket), ws);
          return;
        }

        // Cập nhật cache nếu gói tin WS chứa thông tin chẩn đoán / trạng thái phiên
        if (DIAGNOSTIC_HINT_RE.test(rawStr)) {
          try {
            const parsed = JSON.parse(rawStr);
            cacheDiagnosticPayload(parsed, Date.now());
          } catch {}
        }

        // Chuyển tiếp tức thời sang toàn bộ các viewer
        broadcastRaw(rawStr, ws);
      });

      ws.on('close', () => {
        viewers.delete(ws);
      });

      ws.on('error', () => {
        viewers.delete(ws);
      });
    });

    server.on('error', (err) => {
      reject(err);
    });

    server.listen(port, '0.0.0.0', () => {
      resolve({
        port,
        ingestExternalPacket: (packet) => {
          if (!packet || typeof packet !== 'object') return;
          const now = Date.now();
          if (!packet.hostReceivedAt) {
            packet.hostReceivedAt = now;
          }
          cacheDiagnosticPayload(packet, now);
          broadcastRaw(JSON.stringify(packet));
        },
        close: () => {
          for (const client of viewers) {
            client.terminate();
          }
          wss.close();
          server.close();
        }
      });
    });
  });
}

module.exports = { createIngestServer };
