const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const net = require('net');
const WebSocket = require('ws');

const DEFAULT_LOCAL_PORT = Number(process.env.AGENT_LOCAL_PORT) || 8766;
const DEFAULT_DEVICE_PORT = Number(process.env.AGENT_DEVICE_PORT) || 8766;
const HANDSHAKE_TIMEOUT_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 3000;

/**
 * Cầu nối Agent & Cổng kiểm tra Handshake bắt buộc (Strict Agent Handshake Gate):
 * - Quản lý USB tunnel qua `iproxy` (usbmuxd) nếu khả dụng.
 * - Kiểm tra handshake xác thực (`stage-agent-v1`) trước khi mở khóa nút kích hoạt telemetry.
 * - Tự động ngắt luồng và khóa lại nếu thiết bị bị rút cáp hoặc mất phản hồi handshake.
 * - Hỗ trợ iOS Agent kết nối qua WebSocket hoặc TCP JSON-lines trên cổng tunnel localhost.
 */
class AgentBridgeService extends EventEmitter {
  constructor({ usbService, localPort = DEFAULT_LOCAL_PORT, devicePort = DEFAULT_DEVICE_PORT } = {}) {
    super();
    this.usbService = usbService;
    this.localPort = localPort;
    this.devicePort = devicePort;

    this.iproxyProc = null;
    this.iproxyUdid = null;

    this.transport = null; // 'ws' | 'tcp' | null
    this.ws = null;
    this.tcpSocket = null;
    this.tcpBuffer = '';
    this.heartbeatTimer = null;

    this.state = {
      usbConnected: false,
      device: null,
      serviceStatus: 'DISCONNECTED', // 'DISCONNECTED' | 'CHECKING' | 'VERIFIED' | 'INVALID'
      canStartTelemetry: false,
      streaming: false,
      transport: null,
      agentVersion: null,
      reason: 'Chưa kết nối thiết bị iOS qua USB'
    };

    if (this.usbService) {
      this.usbService.on('changed', (evt) => this.handleUsbChange(evt));
    }
  }

  getState() {
    return { ...this.state };
  }

  emitLog(level, tag, message) {
    this.emit('log', {
      timestamp: Date.now(),
      level,
      tag,
      message
    });
  }

  updateState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.getState());
  }

  stopTunnel() {
    if (this.iproxyProc) {
      try {
        this.iproxyProc.kill('SIGTERM');
      } catch {}
      this.iproxyProc = null;
      this.iproxyUdid = null;
    }
  }

  ensureTunnel(device) {
    if (!device || !this.usbService || !this.usbService.hasIproxy() || device.source !== 'libimobiledevice') {
      return Promise.resolve(false);
    }

    if (this.iproxyProc && this.iproxyUdid === device.udid) {
      return Promise.resolve(true);
    }

    this.stopTunnel();

    return new Promise((resolve) => {
      try {
        const proc = spawn(
          this.usbService.getIproxyBin(),
          [String(this.localPort), String(this.devicePort), '-u', device.udid],
          { stdio: ['ignore', 'pipe', 'pipe'] }
        );
        this.iproxyProc = proc;
        this.iproxyUdid = device.udid;

        proc.on('exit', () => {
          if (this.iproxyProc === proc) {
            this.iproxyProc = null;
            this.iproxyUdid = null;
          }
        });

        this.emitLog(
          'ok',
          'USB',
          `Đã mở đường hầm usbmuxd (iproxy ${this.localPort} -> ${this.devicePort}) cho ${device.shortUdid}`
        );

        // Chờ ngắn để iproxy bind cổng localhost
        setTimeout(() => resolve(true), 250);
      } catch (err) {
        this.emitLog('warn', 'USB', `Không thể khởi chạy iproxy: ${err.message}`);
        resolve(false);
      }
    });
  }

  closeTransport() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      try {
        this.ws.terminate();
      } catch {}
      this.ws = null;
    }
    if (this.tcpSocket) {
      this.tcpSocket.removeAllListeners();
      try {
        this.tcpSocket.destroy();
      } catch {}
      this.tcpSocket = null;
    }
    this.tcpBuffer = '';
    this.transport = null;
  }

  async handleUsbChange({ connected, device }) {
    if (!connected || !device) {
      const wasStreaming = this.state.streaming;
      this.closeTransport();
      this.stopTunnel();

      if (wasStreaming) {
        this.emitLog(
          'error',
          'USB',
          'Thiết bị iOS đã bị ngắt kết nối USB đột ngột — Tự động dừng luồng telemetry và khóa kích hoạt'
        );
      } else {
        this.emitLog('warn', 'USB', 'Đã rút cáp hoặc mất kết nối thiết bị iOS qua USB');
      }

      this.updateState({
        usbConnected: false,
        device: null,
        serviceStatus: 'DISCONNECTED',
        canStartTelemetry: false,
        streaming: false,
        transport: null,
        agentVersion: null,
        reason: 'Chưa kết nối thiết bị iOS qua USB'
      });
      return;
    }

    this.emitLog(
      'ok',
      'USB',
      `Phát hiện thiết bị USB: ${device.name} (${device.shortUdid}) · ${device.iosVersion}`
    );

    this.updateState({
      usbConnected: true,
      device,
      serviceStatus: 'CHECKING',
      canStartTelemetry: false,
      streaming: false,
      reason: 'Đang kiểm tra môi trường dịch vụ Agent trên thiết bị...'
    });

    await this.verifyHandshake();
  }

  /**
   * Thực hiện kiểm tra Handshake bắt buộc tới cổng tunnel Agent (WebSocket trước, fallback TCP JSON-line)
   */
  async verifyHandshake() {
    const device = this.usbService ? this.usbService.currentDevice : this.state.device;
    if (!device) {
      this.closeTransport();
      this.emitLog(
        'error',
        'HANDSHAKE',
        'Chưa có thiết bị iOS kết nối qua USB — Đã chặn kích hoạt luồng dữ liệu'
      );
      this.updateState({
        usbConnected: false,
        device: null,
        serviceStatus: 'DISCONNECTED',
        canStartTelemetry: false,
        streaming: false,
        reason: 'Chưa kết nối thiết bị iOS qua USB'
      });
      return this.getState();
    }

    this.closeTransport();
    this.updateState({
      usbConnected: true,
      device,
      serviceStatus: 'CHECKING',
      canStartTelemetry: false,
      reason: `Đang gửi gói Handshake tới cổng 127.0.0.1:${this.localPort}...`
    });

    await this.ensureTunnel(device);

    // 1. Thử handshake qua WebSocket (ws://127.0.0.1:<localPort>)
    const wsResult = await this.tryWebSocketHandshake();
    if (wsResult.ok) {
      this.onHandshakeVerified('ws', wsResult.ack);
      return this.getState();
    }

    // 2. Fallback sang TCP raw JSON-lines (127.0.0.1:<localPort>)
    const tcpResult = await this.tryTcpHandshake();
    if (tcpResult.ok) {
      this.onHandshakeVerified('tcp', tcpResult.ack);
      return this.getState();
    }

    // Thất bại cả 2 -> Khóa cứng nút kích hoạt
    const reason =
      'Không nhận diện được môi trường dịch vụ Agent trên thiết bị (Handshake thất bại) — Đã chặn kích hoạt';
    this.emitLog('error', 'HANDSHAKE', reason);
    this.updateState({
      usbConnected: true,
      device,
      serviceStatus: 'INVALID',
      canStartTelemetry: false,
      streaming: false,
      transport: null,
      agentVersion: null,
      reason
    });
    return this.getState();
  }

  tryWebSocketHandshake() {
    return new Promise((resolve) => {
      let settled = false;
      const ws = new WebSocket(`ws://127.0.0.1:${this.localPort}`, {
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS
      });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.removeAllListeners();
        try {
          ws.terminate();
        } catch {}
        resolve({ ok: false });
      }, HANDSHAKE_TIMEOUT_MS);

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'handshake',
            protocol: 'stage-agent-v1',
            client: 'mac-stage-visualizer',
            ts: Date.now()
          })
        );
      });

      ws.on('message', (data) => {
        if (settled) return;
        try {
          const parsed = JSON.parse(data.toString('utf8'));
          if (parsed && parsed.type === 'handshake_ack' && parsed.ok === true) {
            settled = true;
            clearTimeout(timer);
            this.ws = ws;
            this.attachWebSocketRuntime(ws);
            resolve({ ok: true, ack: parsed });
          }
        } catch {}
      });

      ws.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeAllListeners();
        try {
          ws.terminate();
        } catch {}
        resolve({ ok: false });
      });

      ws.on('close', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false });
      });
    });
  }

  tryTcpHandshake() {
    return new Promise((resolve) => {
      let settled = false;
      let buffer = '';
      const socket = net.createConnection({ host: '127.0.0.1', port: this.localPort });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        socket.destroy();
        resolve({ ok: false });
      }, HANDSHAKE_TIMEOUT_MS);

      socket.on('connect', () => {
        socket.write(
          JSON.stringify({
            type: 'handshake',
            protocol: 'stage-agent-v1',
            client: 'mac-stage-visualizer',
            ts: Date.now()
          }) + '\n'
        );
      });

      socket.on('data', (chunk) => {
        if (settled) return;
        buffer += chunk.toString('utf8');
        const nlIdx = buffer.indexOf('\n');
        if (nlIdx === -1) return;

        const firstLine = buffer.slice(0, nlIdx).trim();
        const remaining = buffer.slice(nlIdx + 1);
        try {
          const parsed = JSON.parse(firstLine);
          if (parsed && parsed.type === 'handshake_ack' && parsed.ok === true) {
            settled = true;
            clearTimeout(timer);
            this.tcpSocket = socket;
            this.tcpBuffer = remaining;
            this.attachTcpRuntime(socket);
            resolve({ ok: true, ack: parsed });
          }
        } catch {
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resolve({ ok: false });
        }
      });

      socket.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve({ ok: false });
      });

      socket.on('close', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false });
      });
    });
  }

  onHandshakeVerified(transport, ack) {
    this.transport = transport;
    const agentVersion = ack.agentVersion || ack.version || 'stage-agent-v1';

    this.emitLog(
      'ok',
      'HANDSHAKE',
      `Xác thực thành công iOS Agent (${agentVersion}) qua ${transport.toUpperCase()} Tunnel — Đã mở khóa luồng Telemetry`
    );

    this.updateState({
      serviceStatus: 'VERIFIED',
      canStartTelemetry: true,
      streaming: false,
      transport,
      agentVersion,
      reason: `Dịch vụ hợp lệ (${agentVersion}) — Sẵn sàng kích hoạt luồng dữ liệu`
    });

    // Nếu gói handshake_ack có sẵn thông tin phiên ban đầu, phát luôn lên UI
    if (ack.session || ack.pid || ack.baseAddress || ack.gworld) {
      this.emit('packet', {
        type: 'status',
        ...ack,
        hostReceivedAt: Date.now()
      });
    }

    this.startHeartbeat();
  }

  startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      const ping = JSON.stringify({ type: 'ping', ts: Date.now() });
      if (this.transport === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(ping);
      } else if (this.transport === 'tcp' && this.tcpSocket && !this.tcpSocket.destroyed) {
        this.tcpSocket.write(ping + '\n');
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  attachWebSocketRuntime(ws) {
    ws.on('message', (data) => {
      this.handleIncomingRawPacket(data.toString('utf8'));
    });

    ws.on('close', () => this.handleTransportLost('Mất kết nối WebSocket tới iOS Agent'));
    ws.on('error', () => this.handleTransportLost('Lỗi đường truyền WebSocket tới iOS Agent'));
  }

  attachTcpRuntime(socket) {
    socket.on('data', (chunk) => {
      this.tcpBuffer += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = this.tcpBuffer.indexOf('\n')) !== -1) {
        const line = this.tcpBuffer.slice(0, nlIdx).trim();
        this.tcpBuffer = this.tcpBuffer.slice(nlIdx + 1);
        if (line) {
          this.handleIncomingRawPacket(line);
        }
      }
    });

    socket.on('close', () => this.handleTransportLost('Mất kết nối TCP Tunnel tới iOS Agent'));
    socket.on('error', () => this.handleTransportLost('Lỗi đường truyền TCP Tunnel tới iOS Agent'));
  }

  handleIncomingRawPacket(rawText) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!parsed || parsed.type === 'pong' || parsed.type === 'handshake_ack') return;

    if (!parsed.hostReceivedAt) {
      parsed.hostReceivedAt = Date.now();
    }

    // Chỉ chuyển tiếp frame tọa độ khi người dùng đã kích hoạt luồng; bản tin log/status luôn cập nhật
    const isFrame = Array.isArray(parsed.objects) || parsed.type === 'frame';
    if (isFrame && !this.state.streaming) {
      return;
    }

    this.emit('packet', parsed);
  }

  handleTransportLost(reason) {
    const wasStreaming = this.state.streaming;
    this.closeTransport();

    if (wasStreaming) {
      this.emitLog('error', 'HANDSHAKE', `${reason} — Tự động dừng luồng dữ liệu và khóa kích hoạt`);
    } else if (this.state.serviceStatus === 'VERIFIED') {
      this.emitLog('warn', 'HANDSHAKE', `${reason} — Cần kiểm tra lại trước khi kích hoạt`);
    }

    this.updateState({
      serviceStatus: this.state.usbConnected ? 'INVALID' : 'DISCONNECTED',
      canStartTelemetry: false,
      streaming: false,
      transport: null,
      reason
    });
  }

  startTelemetryStream() {
    if (!this.state.canStartTelemetry || this.state.serviceStatus !== 'VERIFIED') {
      this.emitLog(
        'error',
        'GATE',
        'Từ chối kích hoạt: Thiết bị chưa vượt qua kiểm tra Handshake dịch vụ Agent'
      );
      return { ok: false, state: this.getState() };
    }

    const cmd = JSON.stringify({ type: 'start_stream', ts: Date.now() });
    if (this.transport === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(cmd);
    } else if (this.transport === 'tcp' && this.tcpSocket && !this.tcpSocket.destroyed) {
      this.tcpSocket.write(cmd + '\n');
    } else {
      this.handleTransportLost('Không thể gửi lệnh khởi động tới iOS Agent');
      return { ok: false, state: this.getState() };
    }

    this.emitLog('ok', 'STREAM', 'Đã kích hoạt luồng nhận dữ liệu Telemetry từ iOS Agent');
    this.updateState({
      streaming: true,
      reason: 'Đang nhận luồng Telemetry trực tiếp từ iOS Agent'
    });
    return { ok: true, state: this.getState() };
  }

  stopTelemetryStream() {
    if (!this.state.streaming) {
      return { ok: true, state: this.getState() };
    }

    const cmd = JSON.stringify({ type: 'stop_stream', ts: Date.now() });
    if (this.transport === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(cmd);
    } else if (this.transport === 'tcp' && this.tcpSocket && !this.tcpSocket.destroyed) {
      this.tcpSocket.write(cmd + '\n');
    }

    this.emitLog('warn', 'STREAM', 'Đã tạm dừng luồng Telemetry từ iOS Agent');
    this.updateState({
      streaming: false,
      reason: this.state.canStartTelemetry
        ? `Dịch vụ hợp lệ (${this.state.agentVersion}) — Đã tạm dừng luồng`
        : this.state.reason
    });
    return { ok: true, state: this.getState() };
  }

  dispose() {
    this.closeTransport();
    this.stopTunnel();
  }
}

module.exports = { AgentBridgeService };
