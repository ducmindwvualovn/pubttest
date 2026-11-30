import UIKit

/// Cửa sổ overlay cấp hệ thống, xuyên cảm ứng hoàn toàn.
/// Mọi thao tác chạm trên màn hình đều đi xuyên qua (hitTest trả về nil).
final class PassThroughWindow: UIWindow {

    override init(frame: CGRect) {
        super.init(frame: frame)
        configure()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func configure() {
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
        // Mức windowLevel rất cao để vẽ đè lên SpringBoard và các ứng dụng khác
        windowLevel = UIWindow.Level(rawValue: 100_000)
        clipsToBounds = false
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        return nil
    }
}
