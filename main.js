const { app, BrowserWindow, ipcMain, systemPreferences } = require('electron');
const path = require('path');
const os = require('os');
const { createIngestServer } = require('./server/ingestServer');
const { UsbDeviceService } = require('./services/usbDeviceService');
const { AgentBridgeService } = require('./services/agentBridgeService');

const PORT = Number(process.env.INGEST_PORT) || 8765;
let mainWindow = null;
let ingestServer = null;
let usbService = null;
let agentBridge = null;

// Giảm độ trễ khung hình trên macOS
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

function getLocalIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const results = [];
  for (const [name, netList] of Object.entries(interfaces)) {
    if (!netList) continue;
    for (const net of netList) {
      if (net.family === 'IPv4' && !net.internal) {
        results.push({ name, address: net.address });
      }
    }
  }
  return results;
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1020,
    minHeight: 660,
    backgroundColor: '#0b0f17',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('host:get-network-info', () => {
  return {
    port: PORT,
    wsUrl: `ws://127.0.0.1:${PORT}`,
    httpUrl: `http://127.0.0.1:${PORT}/frame`,
    statusHttpUrl: `http://127.0.0.1:${PORT}/status`,
    logHttpUrl: `http://127.0.0.1:${PORT}/log`,
    agentLocalPort: agentBridge ? agentBridge.localPort : 8766,
    lanAddresses: getLocalIPv4Addresses()
  };
});

ipcMain.handle('usb:get-state', () => {
  return agentBridge ? agentBridge.getState() : null;
});

ipcMain.handle('usb:scan-and-verify', async () => {
  if (usbService) {
    await usbService.scanNow();
  }
  if (agentBridge) {
    return agentBridge.verifyHandshake();
  }
  return null;
});

ipcMain.handle('agent:start-stream', () => {
  return agentBridge ? agentBridge.startTelemetryStream() : { ok: false };
});

ipcMain.handle('agent:stop-stream', () => {
  return agentBridge ? agentBridge.stopTelemetryStream() : { ok: false };
});

ipcMain.handle('media:request-camera-access', async () => {
  if (process.platform === 'darwin' && typeof systemPreferences.askForMediaAccess === 'function') {
    const granted = await systemPreferences.askForMediaAccess('camera');
    return { granted };
  }
  return { granted: true };
});

app.whenReady().then(async () => {
  try {
    ingestServer = await createIngestServer({
      port: PORT,
      staticDir: path.join(__dirname, 'renderer')
    });
    console.log(`[IngestServer] Listening on http://0.0.0.0:${PORT} & ws://0.0.0.0:${PORT}`);
  } catch (err) {
    console.error('[IngestServer] Failed to bind port:', err.message);
  }

  usbService = new UsbDeviceService({ pollIntervalMs: 2500 });
  agentBridge = new AgentBridgeService({ usbService });

  agentBridge.on('state', (state) => {
    sendToRenderer('agent:state-changed', state);
  });

  agentBridge.on('log', (entry) => {
    sendToRenderer('agent:diagnostic-log', entry);
    if (ingestServer) {
      ingestServer.ingestExternalPacket({ type: 'log', ...entry });
    }
  });

  agentBridge.on('packet', (packet) => {
    // Đẩy trực tiếp gói dữ liệu từ USB Tunnel vào IngestServer để Web Worker xử lý ngoài UI thread
    if (ingestServer) {
      ingestServer.ingestExternalPacket(packet);
    }
  });

  createWindow();
  usbService.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (usbService) {
    usbService.stop();
    usbService = null;
  }
  if (agentBridge) {
    agentBridge.dispose();
    agentBridge = null;
  }
  if (ingestServer) {
    ingestServer.close();
    ingestServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
