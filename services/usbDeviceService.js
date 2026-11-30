const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const COMMON_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

function resolveBinary(name) {
  for (const dir of COMMON_BIN_DIRS) {
    const fullPath = path.join(dir, name);
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return name;
}

function execFileAsync(cmd, args, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(Object.assign(err, { stdout, stderr }));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function shortenUdid(udid) {
  if (!udid) return '--';
  const clean = String(udid).trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 6)}...${clean.slice(-6)}`;
}

function parseSystemProfilerUsb(jsonText) {
  const devices = [];
  try {
    const root = JSON.parse(jsonText);
    const queue = Array.isArray(root?.SPUSBDataType) ? [...root.SPUSBDataType] : [];
    while (queue.length > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node._items)) {
        queue.push(...node._items);
      }
      const vendor = String(node.manufacturer || node.vendor_id || '');
      const name = String(node._name || '');
      const isAppleIos =
        /apple/i.test(vendor) &&
        (/iphone|ipad|ipod/i.test(name) || String(node.vendor_id || '').toLowerCase().includes('0x05ac'));

      if (isAppleIos && /iphone|ipad|ipod/i.test(name)) {
        const serial = String(node.serial_num || '').trim();
        devices.push({
          udid: serial || `usb-${name.replace(/\s+/g, '-').toLowerCase()}`,
          shortUdid: shortenUdid(serial),
          name,
          iosVersion: node.bcd_device ? `USB ${node.bcd_device}` : 'iOS (USB)',
          productType: name,
          source: 'system_profiler'
        });
      }
    }
  } catch {
    // Bỏ qua lỗi parse nếu system_profiler trả về dữ liệu không hợp lệ
  }
  return devices;
}

/**
 * Giám sát thiết bị iOS kết nối qua cổng USB trên macOS:
 * - Ưu tiên dùng libimobiledevice (`idevice_id` + `ideviceinfo`) để lấy UDID, tên máy và phiên bản iOS chính xác.
 * - Tự động fallback sang `system_profiler SPUSBDataType -json` nếu máy chưa cài libimobiledevice.
 */
class UsbDeviceService extends EventEmitter {
  constructor({ pollIntervalMs = 2500 } = {}) {
    super();
    this.pollIntervalMs = pollIntervalMs;
    this.pollTimer = null;
    this.scanning = false;

    this.ideviceIdBin = resolveBinary('idevice_id');
    this.ideviceInfoBin = resolveBinary('ideviceinfo');
    this.iproxyBin = resolveBinary('iproxy');

    this.currentDevice = null;
    this.lastFingerprint = 'none';
  }

  hasIproxy() {
    return fs.existsSync(this.iproxyBin);
  }

  getIproxyBin() {
    return this.iproxyBin;
  }

  async queryWithLibimobiledevice() {
    const { stdout } = await execFileAsync(this.ideviceIdBin, ['-l'], 1800);
    const udids = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (udids.length === 0) {
      return [];
    }

    const primaryUdid = udids[0];
    let name = 'iPhone (USB)';
    let iosVersion = '--';
    let productType = 'iPhone';

    try {
      const infoRes = await execFileAsync(this.ideviceInfoBin, ['-u', primaryUdid], 2200);
      const lines = infoRes.stdout.split(/\r?\n/);
      for (const line of lines) {
        const idx = line.indexOf(':');
        if (idx === -1) continue;
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (key === 'DeviceName' && val) name = val;
        else if (key === 'ProductVersion' && val) iosVersion = `iOS ${val}`;
        else if (key === 'ProductType' && val) productType = val;
      }
    } catch {
      // Thiết bị mới cắm có thể chưa Trust xong, vẫn giữ UDID để báo trạng thái
    }

    return [
      {
        udid: primaryUdid,
        shortUdid: shortenUdid(primaryUdid),
        name,
        iosVersion,
        productType,
        source: 'libimobiledevice'
      }
    ];
  }

  async scanNow() {
    if (this.scanning) return this.currentDevice;
    this.scanning = true;

    try {
      let devices = [];
      let usedLibimobiledevice = false;

      if (fs.existsSync(this.ideviceIdBin)) {
        try {
          devices = await this.queryWithLibimobiledevice();
          usedLibimobiledevice = true;
        } catch {
          usedLibimobiledevice = false;
        }
      }

      if (!usedLibimobiledevice && process.platform === 'darwin') {
        try {
          const { stdout } = await execFileAsync('system_profiler', ['SPUSBDataType', '-json'], 3500);
          devices = parseSystemProfilerUsb(stdout);
        } catch {
          devices = [];
        }
      }

      const nextDevice = devices[0] || null;
      const nextFingerprint = nextDevice
        ? `${nextDevice.udid}|${nextDevice.name}|${nextDevice.iosVersion}|${nextDevice.source}`
        : 'none';

      if (nextFingerprint !== this.lastFingerprint) {
        const prevDevice = this.currentDevice;
        this.currentDevice = nextDevice;
        this.lastFingerprint = nextFingerprint;
        this.emit('changed', {
          connected: Boolean(nextDevice),
          device: nextDevice,
          previousDevice: prevDevice
        });
      }

      return this.currentDevice;
    } finally {
      this.scanning = false;
    }
  }

  start() {
    if (this.pollTimer) return;
    this.scanNow();
    this.pollTimer = setInterval(() => {
      this.scanNow();
    }, this.pollIntervalMs);
  }

  stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

module.exports = { UsbDeviceService, shortenUdid };
