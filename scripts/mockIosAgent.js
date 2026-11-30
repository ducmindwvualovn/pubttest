/**
 * Script giả lập iOS Agent lắng nghe trên cổng USB Tunnel (mặc định ws://127.0.0.1:8766)
 * Dùng để kiểm thử giao thức Strict Handshake Gate + luồng Status / Log / Frame 60Hz:
 *   npm run test:agent
 */

const { WebSocketServer } = require('ws');

const PORT = Number(process.env.AGENT_LOCAL_PORT) || 8766;
const wss = new WebSocketServer({ port: PORT, host: '127.0.0.1' });

console.log(`[Mock iOS Agent] Đang lắng nghe Handshake & Tunnel tại ws://127.0.0.1:${PORT}`);

wss.on('connection', (ws) => {
  console.log('[Mock iOS Agent] Mac Host đã kết nối — chờ gói handshake...');
  let streamTimer = null;
  let diagTimer = null;
  let verified = false;

  function stopStreaming() {
    if (streamTimer) {
      clearInterval(streamTimer);
      streamTimer = null;
    }
    if (diagTimer) {
      clearInterval(diagTimer);
      diagTimer = null;
    }
  }

  function startStreaming() {
    stopStreaming();
    let t = 0;
    let step = 0;
    let gworld = '0x281C94E00';
    let plevel = '0x281D12040';
    let gameState = '0x281E40800';

    ws.send(
      JSON.stringify({
        type: 'status',
        pid: 4821,
        version: 'v3.6.0 · Global ARM64',
        baseAddress: '0x104820000',
        gworld,
        plevel,
        gameState,
        scene: 'Đang hoạt động (In-Session)'
      })
    );

    ws.send(
      JSON.stringify({
        type: 'log',
        level: 'ok',
        tag: 'AGENT',
        message: 'Đã gắn PID=4821 · Base=0x104820000 · GWorld=0x281C94E00 · PLevel=0x281D12040'
      })
    );

    streamTimer = setInterval(() => {
      if (ws.readyState !== 1) return;
      t += 1 / 60;
      const objects = [];
      const count = 10 + Math.floor((Math.sin(t * 1.4) + 1) * 6);

      for (let i = 0; i < count; i++) {
        const angle = t * (0.75 + i * 0.07) + i;
        objects.push({
          id: `AGENT-${i + 1}`,
          label: `Target ${i + 1}`,
          x: 0.5 + Math.cos(angle) * (0.16 + (i % 4) * 0.06),
          y: 0.5 + Math.sin(angle) * (0.14 + (i % 3) * 0.07),
          w: 0.036,
          h: 0.074,
          heading: angle + Math.PI / 2,
          distance: Math.round((20 + i * 11 + Math.sin(t + i) * 6) * 10) / 10,
          status: i === 0 ? 'alert' : i % 2 === 0 ? 'moving' : 'normal'
        });
      }

      ws.send(
        JSON.stringify({
          type: 'frame',
          timestamp: Date.now(),
          objects
        })
      );
    }, 16);

    diagTimer = setInterval(() => {
      if (ws.readyState !== 1) return;
      step++;
      const mod = step % 3;
      if (mod === 1) {
        ws.send(
          JSON.stringify({
            type: 'log',
            level: 'ok',
            tag: 'MEM',
            message: `Vòng đọc ổn định · GWorld=${gworld} · GameState=${gameState}`
          })
        );
      } else if (mod === 2) {
        ws.send(
          JSON.stringify({
            type: 'log',
            level: 'warn',
            tag: 'SCENE',
            message: 'Phát hiện chuyển cảnh nhẹ — đang đồng bộ lại danh sách Actor'
          })
        );
      } else {
        ws.send(
          JSON.stringify({
            type: 'log',
            level: 'error',
            tag: 'MEM',
            message: 'Bỏ qua 1 con trỏ Actor không hợp lệ (0x0) trong khung hiện tại'
          })
        );
      }
    }, 2500);
  }

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'handshake' && msg.protocol === 'stage-agent-v1') {
      verified = true;
      console.log('[Mock iOS Agent] Handshake hợp lệ -> trả về handshake_ack');
      ws.send(
        JSON.stringify({
          type: 'handshake_ack',
          ok: true,
          agentVersion: 'stage-agent-v1.2',
          pid: 4821,
          version: 'v3.6.0 · Global ARM64',
          baseAddress: '0x104820000',
          gworld: '0x281C94E00',
          plevel: '0x281D12040',
          gameState: '0x281E40800',
          scene: 'Sảnh chờ (Lobby)'
        })
      );
    } else if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    } else if (msg.type === 'start_stream' && verified) {
      console.log('[Mock iOS Agent] Bắt đầu đẩy luồng Telemetry 60Hz');
      startStreaming();
    } else if (msg.type === 'stop_stream') {
      console.log('[Mock iOS Agent] Dừng luồng Telemetry');
      stopStreaming();
    }
  });

  ws.on('close', () => {
    stopStreaming();
    console.log('[Mock iOS Agent] Mac Host đã ngắt kết nối');
  });
});
