import Foundation
import Darwin

final class DaemonIPCServer {

    private let queue = DispatchQueue(label: "com.overlayhost.daemon.ipc", qos: .utility)
    private let logLock = NSLock()
    private var logs: [HUDLogMessage] = []
    private var serverSocket: Int32 = -1
    private var isRunning = false

    var onConfigUpdate: ((HUDOverlayConfig) -> Void)?
    var onTelemetryRequest: (() -> (active: Bool, fps: Double, frameCount: UInt64, uptime: Int, config: HUDOverlayConfig))?
    var onStopRequested: (() -> Void)?

    func appendLog(_ level: String, _ message: String) {
        let entry = HUDLogMessage(level: level, message: message, timestamp: Date().timeIntervalSince1970)
        logLock.lock()
        logs.append(entry)
        if logs.count > 80 {
            logs.removeFirst(logs.count - 80)
        }
        logLock.unlock()
    }

    private func drainLogs() -> [HUDLogMessage] {
        logLock.lock()
        let copy = logs
        logs.removeAll()
        logLock.unlock()
        return copy
    }

    func start() {
        queue.async { [weak self] in
            self?.runServerLoop()
        }
    }

    func stop() {
        isRunning = false
        if serverSocket >= 0 {
            Darwin.close(serverSocket)
            serverSocket = -1
        }
    }

    private func runServerLoop() {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            appendLog("[LỖI]", "hud-daemon không thể tạo TCP socket (errno=\(errno))")
            return
        }

        var reuse: Int32 = 1
        Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = HUDIPCConstants.port.bigEndian
        addr.sin_addr.s_addr = inet_addr(HUDIPCConstants.host)

        let bindResult = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }

        guard bindResult == 0 else {
            appendLog("[LỖI]", "hud-daemon bind \(HUDIPCConstants.host):\(HUDIPCConstants.port) thất bại (errno=\(errno))")
            Darwin.close(fd)
            return
        }

        guard Darwin.listen(fd, 16) == 0 else {
            appendLog("[LỖI]", "hud-daemon listen thất bại (errno=\(errno))")
            Darwin.close(fd)
            return
        }

        serverSocket = fd
        isRunning = true
        appendLog("[OK]", "hud-daemon IPC đang lắng nghe tại \(HUDIPCConstants.host):\(HUDIPCConstants.port) (PID: \(getpid()))")

        while isRunning {
            var clientAddr = sockaddr_in()
            var addrLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFD = withUnsafeMutablePointer(to: &clientAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.accept(fd, $0, &addrLen)
                }
            }
            if clientFD < 0 {
                if errno == EINTR { continue }
                break
            }
            handleClient(clientFD)
        }
    }

    private func handleClient(_ clientFD: Int32) {
        defer { Darwin.close(clientFD) }

        var buffer = [UInt8](repeating: 0, count: 8192)
        var accumulated = Data()

        while true {
            let n = Darwin.read(clientFD, &buffer, buffer.count)
            if n <= 0 { break }
            accumulated.append(contentsOf: buffer[0..<n])
            if accumulated.contains(0x0A) { break }
        }

        guard !accumulated.isEmpty,
              let lineData = accumulated.split(separator: 0x0A).first,
              let request = try? JSONDecoder().decode(HUDIPCRequest.self, from: Data(lineData)) else {
            return
        }

        var note: String?
        var shouldStop = false

        switch request.command {
        case .ping:
            note = "pong"
        case .getStatus:
            note = "status"
        case .updateConfig:
            if let cfg = request.config {
                cfg.saveToDisk()
                onConfigUpdate?(cfg)
                appendLog("[OK]", "Đã cập nhật cấu hình HUD (khung=\(cfg.showBoxes), nối=\(cfg.showLines), nhãn=\(cfg.showLabels), nét=\(String(format: "%.1f", cfg.strokeWidth)), màu=\(cfg.colorPreset.displayName))")
                note = "config_updated"
            }
        case .stop:
            appendLog("[OK]", "hud-daemon nhận lệnh dừng sạch sẽ từ OverlayHost")
            note = "stopping"
            shouldStop = true
        }

        let telemetry = onTelemetryRequest?() ?? (false, 0, 0, 0, .loadFromDisk())
        let response = HUDIPCResponse(
            ok: true,
            pid: getpid(),
            active: telemetry.active,
            fps: telemetry.fps,
            frameCount: telemetry.frameCount,
            uptimeSeconds: telemetry.uptime,
            config: telemetry.config,
            logs: drainLogs(),
            note: note
        )

        if var outData = try? JSONEncoder().encode(response) {
            outData.append(0x0A)
            outData.withUnsafeBytes { ptr in
                guard let base = ptr.baseAddress else { return }
                var sent = 0
                while sent < outData.count {
                    let written = Darwin.write(clientFD, base.advanced(by: sent), outData.count - sent)
                    if written <= 0 { break }
                    sent += written
                }
            }
        }

        if shouldStop {
            onStopRequested?()
        }
    }
}
