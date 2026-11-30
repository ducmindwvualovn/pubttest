import UIKit

/// Cửa sổ overlay trong suốt không chặn cảm ứng (pass-through).
/// Mọi thao tác chạm trên màn hình sẽ xuyên qua cửa sổ này xuống lớp giao diện bên dưới.
final class PassThroughWindow: UIWindow {

    override init(windowScene: UIWindowScene) {
        super.init(windowScene: windowScene)
        configureAppearance()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func configureAppearance() {
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
        windowLevel = .statusBar + 100
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        // Trả về nil để đảm bảo 100% sự kiện chạm không bị giữ lại
        return nil
    }
}
