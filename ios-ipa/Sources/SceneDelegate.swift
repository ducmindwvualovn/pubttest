import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else {
            DiagnosticLogger.shared.log(.error, "Không thể khởi tạo UIWindowScene")
            return
        }

        let mainWindow = UIWindow(windowScene: windowScene)
        mainWindow.overrideUserInterfaceStyle = .dark
        mainWindow.rootViewController = MainViewController()
        mainWindow.makeKeyAndVisible()
        self.window = mainWindow

        OverlayManager.shared.attach(to: windowScene)
        DiagnosticLogger.shared.log(.ok, "Đã gắn MainWindow và sẵn sàng cho Overlay Pass-Through")
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        OverlayManager.shared.detach()
    }
}
