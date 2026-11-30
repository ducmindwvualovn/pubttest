import UIKit

final class DaemonAppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private let renderController = HUDRenderController()
    private let ipcServer = DaemonIPCServer()
    private var currentConfig = HUDOverlayConfig.loadFromDisk()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let overlayWindow = PassThroughWindow(frame: UIScreen.main.bounds)
        overlayWindow.rootViewController = renderController
        overlayWindow.isHidden = false
        self.window = overlayWindow

        renderController.applyConfig(currentConfig)
        renderController.startRendering()

        ipcServer.appendLog("[OK]", "hud-daemon đã khởi tạo PassThroughWindow (level=\(Int(overlayWindow.windowLevel.rawValue)), PID=\(getpid()))")

        ipcServer.onConfigUpdate = { [weak self] newConfig in
            self?.currentConfig = newConfig
            self?.renderController.applyConfig(newConfig)
        }

        ipcServer.onTelemetryRequest = { [weak self] in
            guard let self = self else {
                return (false, 0, 0, 0, .default)
            }
            return (
                self.currentConfig.enabled,
                self.renderController.currentFPS,
                self.renderController.totalFrames,
                self.renderController.uptimeSeconds,
                self.currentConfig
            )
        }

        ipcServer.onStopRequested = { [weak self] in
            self?.shutdownCleanly()
        }

        ipcServer.start()
        return true
    }

    func shutdownCleanly() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            self?.renderController.stopRendering()
            self?.ipcServer.stop()
            self?.window?.isHidden = true
            self?.window = nil
            try? FileManager.default.removeItem(atPath: HUDIPCConstants.pidFilePath)
            exit(0)
        }
    }
}
