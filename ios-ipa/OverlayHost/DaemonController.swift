import Foundation
import Darwin

struct DaemonTelemetry {
    let isRunning: Bool
    let pid: Int32?
    let fps: Double
    let frameCount: UInt64
    let uptimeSeconds: Int
}

final class DaemonController {
    static let shared = DaemonController()

    private let ipcQueue = DispatchQueue(label: "com.overlayhost.daemon.client", qos: .userInitiated)
    private var pollTimer: Timer?

    private(set) var currentTelemetry = DaemonTelemetry(
        isRunning: false,
        pid: nil,
        fps: 0,
        frameCount: 0,
        uptimeSeconds: 0
    )

    var onTelemetryChanged: ((DaemonTelemetry) -> Void)?

    private init() {}

    func daemonExecutablePath() -> String {
        Bundle.main.bundleURL
            .appendingPathComponent(HUDIPCConstants.daemonExecutableName)
            .path
    }

    func startPolling() {
        pollTimer?.invalidate()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            self?.refreshStatus(silentIfDisconnected: true)
        }
        refreshStatus(silentIfDisconnected: true)
    }

    func stopPolling() {
        pollTimer?.invalidate()
        pollTimer = nil
    }

    func enableOverlay(with config: HUDOverlayConfig) {
        var activeConfig = config
        activeConfig.enabled = true
        activeConfig.saveToDisk()

        ipcQueue.async { [weak self] in
            guard let self = self else { return }

            // Kiểm tra xem hud-daemon đã chạy sẵn từ phiên trước chưa
            if let existing = self.sendRequestSync(HUDIPCRequest(command: .getStatus, config: nil)),
               existing.ok {
                _ = self.sendRequestSync(HUDIPCRequest(command: .updateConfig, config: activeConfig))
                DiagnosticLogger.shared.log(.ok, "Đã kết nối lại hud-daemon đang chạy (PID: \(existing.pid))")
                self.publishTelemetry(DaemonTelemetry(
                    isRunning: true,
                    pid: existing.pid,
                    fps: existing.fps,
                    frameCount: existing.frameCount,
                    uptimeSeconds: existing.uptimeSeconds
                ))
                self.forwardDaemonLogs(existing.logs)
                return
            }

            let execPath = self.daemonExecutablePath()
            let fm = FileManager.default
            guard fm.fileExists(atPath: execPath) else {
                DiagnosticLogger.shared.log(.error, "Không tìm thấy binary hud-daemon tại: \(execPath)")
                return
            }

            if !fm.isExecutableFile(atPath: execPath) {
                _ = Darwin.chmod(execPath, 0o755)
            }

            var spawnedPID: pid_t = 0
            let spawnResult = execPath.withCString { cPath in
                spawn_detached_daemon(cPath, &spawnedPID)
            }

            guard spawnResult == 0, spawnedPID > 0 else {
                let errMsg = String(cString: strerror(spawnResult))
                DiagnosticLogger.shared.log(.error, "posix_spawn hud-daemon thất bại (errno=\(spawnResult): \(errMsg))")
                self.publishTelemetry(DaemonTelemetry(isRunning: false, pid: nil, fps: 0, frameCount: 0, uptimeSeconds: 0))
                return
            }

            DiagnosticLogger.shared.log(.ok, "Đã khởi chạy hud-daemon bằng posix_spawn (PID: \(spawnedPID))")
            self.publishTelemetry(DaemonTelemetry(
                isRunning: true,
                pid: spawnedPID,
                fps: 60.0,
                frameCount: 0,
                uptimeSeconds: 0
            ))

            // Chờ daemon mở cổng TCP 127.0.0.1:47821 rồi đồng bộ cấu hình
            var connected = false
            for _ in 0..<8 {
                usleep(120_000)
                if let resp = self.sendRequestSync(HUDIPCRequest(command: .updateConfig, config: activeConfig)), resp.ok {
                    connected = true
                    self.forwardDaemonLogs(resp.logs)
                    self.publishTelemetry(DaemonTelemetry(
                        isRunning: true,
                        pid: resp.pid,
                        fps: resp.fps,
                        frameCount: resp.frameCount,
                        uptimeSeconds: resp.uptimeSeconds
                    ))
                    break
                }
            }

            if !connected {
                if is_process_alive(spawnedPID) == 1 {
                    DiagnosticLogger.shared.log(.warning, "hud-daemon (PID: \(spawnedPID)) đang chạy nhưng chưa phản hồi IPC TCP")
                } else {
                    DiagnosticLogger.shared.log(.error, "hud-daemon (PID: \(spawnedPID)) đã thoát sớm sau khi spawn")
                    self.publishTelemetry(DaemonTelemetry(isRunning: false, pid: nil, fps: 0, frameCount: 0, uptimeSeconds: 0))
                }
            }
        }
    }

    func disableOverlay(config: HUDOverlayConfig) {
        var disabledConfig = config
        disabledConfig.enabled = false
        disabledConfig.saveToDisk()

        ipcQueue.async { [weak self] in
            guard let self = self else { return }

            let knownPID = self.currentTelemetry.pid ?? self.readPIDFile()

            if let resp = self.sendRequestSync(HUDIPCRequest(command: .stop, config: nil)) {
                self.forwardDaemonLogs(resp.logs)
                DiagnosticLogger.shared.log(.ok, "Đã gửi lệnh dừng sạch sẽ tới hud-daemon (PID: \(resp.pid))")
                usleep(200_000)
            }

            if let pid = knownPID, pid > 0, is_process_alive(pid) == 1 {
                let killRc = Darwin.kill(pid, SIGTERM)
                if killRc == 0 {
                    DiagnosticLogger.shared.log(.ok, "Đã gửi tín hiệu SIGTERM kết thúc hud-daemon (PID: \(pid))")
                } else {
                    DiagnosticLogger.shared.log(.warning, "Không thể gửi SIGTERM tới PID \(pid) (errno=\(errno))")
                }
            }

            try? FileManager.default.removeItem(atPath: HUDIPCConstants.pidFilePath)
            self.publishTelemetry(DaemonTelemetry(isRunning: false, pid: nil, fps: 0, frameCount: 0, uptimeSeconds: 0))
        }
    }

    func updateConfig(_ config: HUDOverlayConfig) {
        config.saveToDisk()
        ipcQueue.async { [weak self] in
            guard let self = self else { return }
            guard let resp = self.sendRequestSync(HUDIPCRequest(command: .updateConfig, config: config)) else {
                return
            }
            self.forwardDaemonLogs(resp.logs)
        }
    }

    func refreshStatus(silentIfDisconnected: Bool) {
        ipcQueue.async { [weak self] in
            guard let self = self else { return }
            if let resp = self.sendRequestSync(HUDIPCRequest(command: .getStatus, config: nil)), resp.ok {
                self.forwardDaemonLogs(resp.logs)
                self.publishTelemetry(DaemonTelemetry(
                    isRunning: true,
                    pid: resp.pid,
                    fps: resp.fps,
                    frameCount: resp.frameCount,
                    uptimeSeconds: resp.uptimeSeconds
                ))
            } else {
                let pidFromFile = self.readPIDFile()
                if let pid = pidFromFile, is_process_alive(pid) == 1 {
                    self.publishTelemetry(DaemonTelemetry(
                        isRunning: true,
                        pid: pid,
                        fps: 0,
                        frameCount: 0,
                        uptimeSeconds: 0
                    ))
                } else {
                    if self.currentTelemetry.isRunning && !silentIfDisconnected {
                        DiagnosticLogger.shared.log(.warning, "Mất kết nối tới hud-daemon")
                    }
                    self.publishTelemetry(DaemonTelemetry(
                        isRunning: false,
                        pid: nil,
                        fps: 0,
                        frameCount: 0,
                        uptimeSeconds: 0
                    ))
                }
            }
        }
    }

    private func readPIDFile() -> Int32? {
        guard let str = try? String(contentsOfFile: HUDIPCConstants.pidFilePath, encoding: .utf8) else {
            return nil
        }
        return Int32(str.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private func forwardDaemonLogs(_ entries: [HUDLogMessage]) {
        for item in entries {
            let level = LogLevel.fromRaw(item.level)
            let date = Date(timeIntervalSince1970: item.timestamp)
            DiagnosticLogger.shared.log(level, "[Daemon] \(item.message)", timestamp: date)
        }
    }

    private func publishTelemetry(_ telemetry: DaemonTelemetry) {
        currentTelemetry = telemetry
        DispatchQueue.main.async { [weak self] in
            self?.onTelemetryChanged?(telemetry)
        }
    }

    private func sendRequestSync(_ request: HUDIPCRequest) -> HUDIPCResponse? {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }

        var timeout = timeval(tv_sec: 1, tv_usec: 0)
        Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = HUDIPCConstants.port.bigEndian
        addr.sin_addr.s_addr = inet_addr(HUDIPCConstants.host)

        let connectRc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard connectRc == 0 else { return nil }

        guard var payload = try? JSONEncoder().encode(request) else { return nil }
        payload.append(0x0A)

        var sent = 0
        let sendOk = payload.withUnsafeBytes { ptr -> Bool in
            guard let base = ptr.baseAddress else { return false }
            while sent < payload.count {
                let n = Darwin.write(fd, base.advanced(by: sent), payload.count - sent)
                if n <= 0 { return false }
                sent += n
            }
            return true
        }
        guard sendOk else { return nil }

        var buffer = [UInt8](repeating: 0, count: 16384)
        var responseData = Data()
        while true {
            let n = Darwin.read(fd, &buffer, buffer.count)
            if n <= 0 { break }
            responseData.append(contentsOf: buffer[0..<n])
            if responseData.contains(0x0A) { break }
        }

        guard let line = responseData.split(separator: 0x0A).first else { return nil }
        return try? JSONDecoder().decode(HUDIPCResponse.self, from: Data(line))
    }
}
