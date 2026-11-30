const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('hostBridge', {
  getNetworkInfo: () => ipcRenderer.invoke('host:get-network-info'),
  getUsbAgentState: () => ipcRenderer.invoke('usb:get-state'),
  scanAndVerifyHandshake: () => ipcRenderer.invoke('usb:scan-and-verify'),
  startAgentStream: () => ipcRenderer.invoke('agent:start-stream'),
  stopAgentStream: () => ipcRenderer.invoke('agent:stop-stream'),
  requestCameraAccess: () => ipcRenderer.invoke('media:request-camera-access'),
  onAgentStateChanged: (cb) => subscribe('agent:state-changed', cb),
  onDiagnosticLog: (cb) => subscribe('agent:diagnostic-log', cb)
});
