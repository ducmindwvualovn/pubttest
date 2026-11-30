import UIKit
import Darwin

// Tách session để hud-daemon không bị kill khi OverlayHost bị vuốt thoát khỏi App Switcher
_ = Darwin.setsid()

// Tránh crash do SIGPIPE khi client đóng socket đột ngột
Darwin.signal(SIGPIPE, SIG_IGN)

// Ghi PID ra file dùng chung để OverlayHost theo dõi
let pidString = "\(getpid())"
try? pidString.write(toFile: HUDIPCConstants.pidFilePath, atomically: true, encoding: .utf8)

// Lắng nghe SIGTERM để dọn dẹp sạch sẽ
Darwin.signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termSource.setEventHandler {
    try? FileManager.default.removeItem(atPath: HUDIPCConstants.pidFilePath)
    exit(0)
}
termSource.resume()

UIApplicationMain(
    CommandLine.argc,
    CommandLine.unsafeArgv,
    nil,
    NSStringFromClass(DaemonAppDelegate.self)
)
