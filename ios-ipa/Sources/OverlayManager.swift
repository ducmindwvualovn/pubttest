import UIKit

final class OverlayManager {
    static let shared = OverlayManager()

    private weak var attachedScene: UIWindowScene?
    private var overlayWindow: PassThroughWindow?
    private var renderView: OverlayRenderView?
    private var diagnosticsTimer: Timer?

    private(set) var isOverlayEnabled = false
    private(set) var isDiagnosticsEnabled = false
    private(set) var latestMetrics = RenderMetrics(fps: 0, frameTimeMs: 0, totalFrames: 0, droppedFrames: 0)

    var onMetricsChanged: ((RenderMetrics) -> Void)?
    var onStateChanged: (() -> Void)?

    private init() {}

    func attach(to scene: UIWindowScene) {
        attachedScene = scene
    }

    func detach() {
        setOverlayEnabled(false)
        setDiagnosticsEnabled(false)
        attachedScene = nil
    }

    func setOverlayEnabled(_ enabled: Bool) {
        guard isOverlayEnabled != enabled else { return }

        if enabled {
            guard let scene = attachedScene else {
                DiagnosticLogger.shared.log(.error, "Chưa có UIWindowScene để bật lớp Overlay")
                return
            }

            let window = PassThroughWindow(windowScene: scene)
            let vc = UIViewController()
            vc.view.backgroundColor = .clear
            vc.view.isUserInteractionEnabled = false

            let view = OverlayRenderView(frame: vc.view.bounds)
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.onMetricsUpdate = { [weak self] metrics in
                self?.latestMetrics = metrics
                self?.onMetricsChanged?(metrics)
            }

            vc.view.addSubview(view)
            window.rootViewController = vc
            window.isHidden = false

            view.startRendering()
            overlayWindow = window
            renderView = view
            isOverlayEnabled = true

            DiagnosticLogger.shared.log(.ok, "Đã bật lớp Overlay Pass-Through (không chặn cảm ứng)")
        } else {
            renderView?.stopRendering()
            renderView = nil
            overlayWindow?.isHidden = true
            overlayWindow = nil
            isOverlayEnabled = false
            latestMetrics = RenderMetrics(fps: 0, frameTimeMs: 0, totalFrames: 0, droppedFrames: 0)
            onMetricsChanged?(latestMetrics)

            DiagnosticLogger.shared.log(.ok, "Đã tắt lớp Overlay")
        }

        onStateChanged?()
    }

    func setDiagnosticsEnabled(_ enabled: Bool) {
        guard isDiagnosticsEnabled != enabled else { return }
        isDiagnosticsEnabled = enabled

        if enabled {
            DiagnosticLogger.shared.log(.ok, "Đã bật dịch vụ kiểm tra chẩn đoán định kỳ (chu kỳ 3 giây)")
            runSingleDiagnosticCheck()
            diagnosticsTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
                self?.runSingleDiagnosticCheck()
            }
        } else {
            diagnosticsTimer?.invalidate()
            diagnosticsTimer = nil
            DiagnosticLogger.shared.log(.ok, "Đã dừng dịch vụ kiểm tra chẩn đoán")
        }

        onStateChanged?()
    }

    func runSingleDiagnosticCheck() {
        let snap = DeviceEnvironment.captureSnapshot()

        if !snap.isUnsandboxed {
            DiagnosticLogger.shared.log(
                .warning,
                "Môi trường đang bị sandbox giới hạn (chưa có quyền TrollStore no-sandbox)"
            )
        } else {
            DiagnosticLogger.shared.log(
                .ok,
                "Môi trường TrollStore hợp lệ (unsandboxed), RAM tiến trình: \(String(format: "%.1f", snap.memoryUsedMB)) MB"
            )
        }

        if ProcessInfo.processInfo.thermalState == .serious || ProcessInfo.processInfo.thermalState == .critical {
            DiagnosticLogger.shared.log(.warning, "Nhiệt độ thiết bị cao: \(snap.thermalStateText)")
        }

        if isOverlayEnabled {
            if latestMetrics.fps > 0 && latestMetrics.fps < 45 {
                DiagnosticLogger.shared.log(
                    .warning,
                    "FPS overlay giảm (\(String(format: "%.1f", latestMetrics.fps)) FPS, drop: \(latestMetrics.droppedFrames))"
                )
            } else if latestMetrics.fps >= 45 {
                DiagnosticLogger.shared.log(
                    .ok,
                    "Overlay ổn định: \(String(format: "%.1f", latestMetrics.fps)) FPS (\(String(format: "%.2f", latestMetrics.frameTimeMs)) ms)"
                )
            }
        }
    }
}
