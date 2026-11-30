import UIKit
import Darwin

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        Darwin.signal(SIGPIPE, SIG_IGN)

        let mainWindow = UIWindow(frame: UIScreen.main.bounds)
        mainWindow.overrideUserInterfaceStyle = .dark
        mainWindow.rootViewController = MainViewController()
        mainWindow.makeKeyAndVisible()
        self.window = mainWindow

        DiagnosticLogger.shared.log(.ok, "OverlayHost đã khởi chạy (PID: \(getpid()))")
        return true
    }
}
