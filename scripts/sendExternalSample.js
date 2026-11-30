/**
 * Script phụ trợ: Giả lập thiết bị ngoài gửi đầy đủ:
 * 1. Chuỗi khởi động phiên (Service -> gắn PID -> lấy Base Address -> GWorld -> trạng thái sảnh/trận)
 * 2. Bản tin HTTP POST (/status, /log) + luồng WebSocket 60Hz (Frame tọa độ & Live Diagnostic Log)
 *
 * Chạy bằng lệnh: npm run test:sender
 */

const http = require('http');
const WebSocket = require('ws');

const PORT = Number(process.env.INGEST_PORT) || 8765;
const HOST = process.env.INGEST_HOST || '127.0.0.1';
const WS_URL = process.env.WS_URL || `ws://${HOST}:${PORT}`;

function postHttpJson(pathname, payload) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: HOST,
        port: PORT,
        path: pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }
    );
    req.on('error', () => resolve(0));
    req.write(body);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const ws = new WebSocket(WS_URL);

ws.on('open', async () => {
  console.log(`[External Sender] Đã kết nối tới ${WS_URL}`);
  console.log('[External Sender] Đang phát chuỗi khởi tạo phiên (Service -> PID -> Base -> GWorld)...');

  // Bước 1: Khởi động service (gửi qua HTTP POST /status & /log để kiểm chứng song song HTTP + WS)
  await postHttpJson('/status', {
    device: 'iPhone 15 Pro Max (iOS 17.5)',
    version: 'v3.6.0',
    config: 'Global ARM64',
    scene: 'Khởi động Service',
    objectCount: 0
  });
  await postHttpJson('/log', {
    level: 'ok',
    tag: 'SERVICE',
    message: 'Khởi chạy dịch vụ Telemetry Bridge thành công (HTTP + WS Ready)'
  });

  await sleep(350);

  // Bước 2: Dò và gắn PID
  ws.send(
    JSON.stringify({
      type: 'status',
      pid: 4821,
      scene: 'Đã gắn PID'
    })
  );
  ws.send(
    JSON.stringify({
      type: 'log',
      level: 'ok',
      tag: 'PID',
      message: 'Đã tìm thấy và gắn tiến trình mục tiêu PID = 4821'
    })
  );

  await sleep(350);

  // Bước 3: Lấy Base Address
  ws.send(
    JSON.stringify({
      type: 'status',
      baseAddress: '0x104820000',
      scene: 'Sảnh chờ (Lobby)'
    })
  );
  ws.send(
    JSON.stringify({
      type: 'log',
      level: 'ok',
      tag: 'BASE',
      message: 'Xác định Mach-O Image Base Address = 0x104820000'
    })
  );

  await sleep(350);

  // Bước 4: Cảnh báo chờ GWorld khi ở sảnh rồi đồng bộ thành công
  ws.send(
    JSON.stringify({
      type: 'log',
      level: 'warn',
      tag: 'GWORLD',
      message: 'Đang ở Sảnh chờ — con trỏ GWorld đang chuyển tiếp, thử đọc lại sau 300ms...'
    })
  );

  await sleep(350);

  let currentGWorld = '0x281C94E00';
  ws.send(
    JSON.stringify({
      type: 'status',
      gworld: currentGWorld,
      scene: 'Đang hoạt động (In-Session)'
    })
  );
  ws.send(
    JSON.stringify({
      type: 'log',
      level: 'ok',
      tag: 'GWORLD',
      message: `Đồng bộ thành công GWorld = ${currentGWorld} — bắt đầu đẩy khung tọa độ 60Hz`
    })
  );

  // Bước 5: Phát luồng khung hình 60Hz kèm sự kiện chẩn đoán định kỳ
  let t = 0;
  let diagStep = 0;

  setInterval(() => {
    t += 1 / 60;
    const objects = [];
    const dynamicCount = 8 + Math.floor((Math.sin(t * 1.5) + 1) * 6);

    for (let i = 0; i < dynamicCount; i++) {
      const angle = t * (0.8 + i * 0.08) + i;
      const radiusX = 0.18 + (i % 4) * 0.06;
      const radiusY = 0.15 + (i % 3) * 0.07;

      objects.push({
        id: `IOS-${i + 1}`,
        label: `iOS Track ${i + 1}`,
        x: 0.5 + Math.cos(angle) * radiusX,
        y: 0.5 + Math.sin(angle) * radiusY,
        w: 0.035,
        h: 0.075,
        heading: angle + Math.PI / 2,
        distance: Math.round((25 + i * 9 + Math.sin(t + i) * 5) * 10) / 10,
        status: i === 0 ? 'alert' : i % 2 === 0 ? 'moving' : 'normal'
      });
    }

    ws.send(
      JSON.stringify({
        timestamp: Date.now(),
        objects
      })
    );
  }, 16);

  // Phát bản tin chẩn đoán định kỳ (OK / CẢNH BÁO / LỖI) mỗi 2.4 giây để kiểm thử bộ lọc & tự cuộn
  setInterval(() => {
    diagStep++;
    const mod = diagStep % 4;
    if (mod === 1) {
      ws.send(
        JSON.stringify({
          type: 'log',
          level: 'ok',
          tag: 'HEARTBEAT',
          message: `Phiên ổn định · PID=4821 · GWorld=${currentGWorld} · Độ trễ vòng đọc < 0.8ms`
        })
      );
    } else if (mod === 2) {
      ws.send(
        JSON.stringify({
          type: 'log',
          level: 'warn',
          tag: 'SCENE',
          message: 'Biến động số lượng đối tượng trong vùng quan sát — tự động cân chỉnh bộ đệm'
        })
      );
    } else if (mod === 3) {
      ws.send(
        JSON.stringify({
          type: 'log',
          level: 'error',
          tag: 'MEM',
          message: 'Bỏ qua 1 thực thể có địa chỉ con trỏ không hợp lệ (0x00000000) tại danh sách Actor'
        })
      );
    } else {
      currentGWorld =
        '0x281C' +
        Math.floor(0x90000 + Math.random() * 0x0ffff)
          .toString(16)
          .toUpperCase();
      ws.send(
        JSON.stringify({
          type: 'status',
          gworld: currentGWorld,
          scene: diagStep % 8 === 0 ? 'Sảnh chờ (Chuyển trận)' : 'Đang hoạt động (In-Session)'
        })
      );
      ws.send(
        JSON.stringify({
          type: 'log',
          level: 'ok',
          tag: 'GWORLD',
          message: `Cập nhật địa chỉ GWorld mới = ${currentGWorld}`
        })
      );
    }
  }, 2400);
});

ws.on('error', (err) => {
  console.error(
    '[External Sender] Lỗi kết nối. Hãy đảm bảo ứng dụng hoặc server đang chạy trước.',
    err.message || ''
  );
});
