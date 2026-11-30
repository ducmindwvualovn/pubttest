import UIKit
import QuartzCore

/// Mô hình dữ liệu một khung hình để nối dữ liệu thực tế về sau.
struct OverlayBoxItem {
    let rectNormalized: CGRect // Toạ độ chuẩn hoá 0.0...1.0
    let label: String
    let accentColor: UIColor
}

struct OverlayFrameModel {
    let items: [OverlayBoxItem]
    let statusBanner: String?
}

struct RenderMetrics {
    let fps: Double
    let frameTimeMs: Double
    let totalFrames: UInt64
    let droppedFrames: UInt64
}

/// Bộ vẽ cơ bản trên nền trong suốt, dùng CADisplayLink để kiểm tra độ mượt khung hình (60Hz / 120Hz ProMotion).
final class OverlayRenderView: UIView {

    var onMetricsUpdate: ((RenderMetrics) -> Void)?

    private var displayLink: CADisplayLink?
    private var lastFrameTimestamp: CFTimeInterval = 0
    private var fpsSampleStart: CFTimeInterval = 0
    private var fpsFrameCount: Int = 0
    private var currentFPS: Double = 0
    private var lastFrameTimeMs: Double = 0
    private var totalFrames: UInt64 = 0
    private var droppedFrames: UInt64 = 0
    private var phase: CGFloat = 0

    private var customFrameModel: OverlayFrameModel?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
        contentMode = .redraw
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        stopRendering()
    }

    func updateFrame(_ model: OverlayFrameModel?) {
        customFrameModel = model
    }

    func startRendering() {
        guard displayLink == nil else { return }

        let link = CADisplayLink(target: self, selector: #selector(handleDisplayLink(_:)))
        let maxHz = Float(max(60, UIScreen.main.maximumFramesPerSecond))
        if #available(iOS 15.0, *) {
            link.preferredFrameRateRange = CAFrameRateRange(
                minimum: 60,
                maximum: maxHz,
                preferred: maxHz
            )
        } else {
            link.preferredFramesPerSecond = Int(maxHz)
        }

        lastFrameTimestamp = 0
        fpsSampleStart = 0
        fpsFrameCount = 0
        totalFrames = 0
        droppedFrames = 0

        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    func stopRendering() {
        displayLink?.invalidate()
        displayLink = nil
    }

    @objc private func handleDisplayLink(_ link: CADisplayLink) {
        let now = link.timestamp
        if lastFrameTimestamp > 0 {
            let dt = now - lastFrameTimestamp
            lastFrameTimeMs = dt * 1000.0
            let expectedBudget = 1.0 / Double(max(60, UIScreen.main.maximumFramesPerSecond))
            if dt > expectedBudget * 1.65 {
                droppedFrames += 1
            }
            phase += CGFloat(dt) * 1.4
            if phase > .pi * 2 {
                phase -= .pi * 2
            }
        }
        lastFrameTimestamp = now
        totalFrames += 1

        if fpsSampleStart == 0 {
            fpsSampleStart = now
        }
        fpsFrameCount += 1

        let elapsed = now - fpsSampleStart
        if elapsed >= 0.5 {
            currentFPS = Double(fpsFrameCount) / elapsed
            fpsSampleStart = now
            fpsFrameCount = 0

            onMetricsUpdate?(RenderMetrics(
                fps: currentFPS,
                frameTimeMs: lastFrameTimeMs,
                totalFrames: totalFrames,
                droppedFrames: droppedFrames
            ))
        }

        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        ctx.clear(rect)

        let safe = safeAreaInsets
        let drawBounds = rect.inset(by: UIEdgeInsets(
            top: max(12, safe.top + 6),
            left: 12,
            bottom: max(12, safe.bottom + 6),
            right: 12
        ))

        drawCornerBrackets(in: drawBounds, ctx: ctx)
        drawStatusBadge(in: drawBounds)

        if let customModel = customFrameModel, !customModel.items.isEmpty {
            for item in customModel.items {
                let targetRect = CGRect(
                    x: rect.width * item.rectNormalized.origin.x,
                    y: rect.height * item.rectNormalized.origin.y,
                    width: rect.width * item.rectNormalized.size.width,
                    height: rect.height * item.rectNormalized.size.height
                )
                drawBoundingBox(targetRect, label: item.label, color: item.accentColor, ctx: ctx)
            }
        } else {
            drawDemoMotionTarget(in: drawBounds, ctx: ctx)
        }
    }

    private func drawCornerBrackets(in bounds: CGRect, ctx: CGContext) {
        let len: CGFloat = 18
        ctx.saveGState()
        ctx.setStrokeColor(UIColor.systemCyan.withAlphaComponent(0.65).cgColor)
        ctx.setLineWidth(2.0)

        let corners: [(CGPoint, CGPoint, CGPoint)] = [
            (CGPoint(x: bounds.minX, y: bounds.minY + len), CGPoint(x: bounds.minX, y: bounds.minY), CGPoint(x: bounds.minX + len, y: bounds.minY)),
            (CGPoint(x: bounds.maxX - len, y: bounds.minY), CGPoint(x: bounds.maxX, y: bounds.minY), CGPoint(x: bounds.maxX, y: bounds.minY + len)),
            (CGPoint(x: bounds.minX, y: bounds.maxY - len), CGPoint(x: bounds.minX, y: bounds.maxY), CGPoint(x: bounds.minX + len, y: bounds.maxY)),
            (CGPoint(x: bounds.maxX - len, y: bounds.maxY), CGPoint(x: bounds.maxX, y: bounds.maxY), CGPoint(x: bounds.maxX, y: bounds.maxY - len))
        ]

        for (p1, p2, p3) in corners {
            ctx.move(to: p1)
            ctx.addLine(to: p2)
            ctx.addLine(to: p3)
        }
        ctx.strokePath()
        ctx.restoreGState()
    }

    private func drawStatusBadge(in bounds: CGRect) {
        let fpsText = currentFPS > 0 ? String(format: "%.0f FPS", currentFPS) : "-- FPS"
        let msText = lastFrameTimeMs > 0 ? String(format: "%.1f ms", lastFrameTimeMs) : "-- ms"
        let text = "OVERLAY PASS-THROUGH • \(fpsText) • \(msText) • DROP \(droppedFrames)"

        let attrs: [NSAttributedString.Key: Any] = [
            .font: UIFont.monospacedSystemFont(ofSize: 10.5, weight: .semibold),
            .foregroundColor: UIColor.systemGreen
        ]
        let size = (text as NSString).size(withAttributes: attrs)
        let badgeRect = CGRect(
            x: bounds.midX - (size.width + 16) / 2,
            y: bounds.minY + 4,
            width: size.width + 16,
            height: size.height + 8
        )

        let pill = UIBezierPath(roundedRect: badgeRect, cornerRadius: 8)
        UIColor.black.withAlphaComponent(0.55).setFill()
        pill.fill()
        UIColor.systemGreen.withAlphaComponent(0.55).setStroke()
        pill.lineWidth = 1
        pill.stroke()

        (text as NSString).draw(
            at: CGPoint(x: badgeRect.minX + 8, y: badgeRect.minY + 4),
            withAttributes: attrs
        )
    }

    private func drawDemoMotionTarget(in bounds: CGRect, ctx: CGContext) {
        // Vẽ mục tiêu chuyển động mượt để kiểm tra giật/khựng khung hình
        let centerX = bounds.midX + cos(phase) * min(90, bounds.width * 0.25)
        let centerY = bounds.maxY - 95 + sin(phase * 2) * 22
        let boxRect = CGRect(x: centerX - 42, y: centerY - 28, width: 84, height: 56)

        drawBoundingBox(
            boxRect,
            label: "DEMO • MƯỢT \(Int(currentFPS.rounded()))Hz",
            color: .systemGreen,
            ctx: ctx
        )

        // Tâm chữ thập nhỏ tại tâm khung demo
        ctx.saveGState()
        ctx.setStrokeColor(UIColor.systemYellow.withAlphaComponent(0.85).cgColor)
        ctx.setLineWidth(1.2)
        ctx.move(to: CGPoint(x: centerX - 6, y: centerY))
        ctx.addLine(to: CGPoint(x: centerX + 6, y: centerY))
        ctx.move(to: CGPoint(x: centerX, y: centerY - 6))
        ctx.addLine(to: CGPoint(x: centerX, y: centerY + 6))
        ctx.strokePath()
        ctx.restoreGState()
    }

    private func drawBoundingBox(_ rect: CGRect, label: String, color: UIColor, ctx: CGContext) {
        ctx.saveGState()
        ctx.setStrokeColor(color.withAlphaComponent(0.9).cgColor)
        ctx.setLineWidth(1.6)
        ctx.stroke(rect)

        let attrs: [NSAttributedString.Key: Any] = [
            .font: UIFont.monospacedSystemFont(ofSize: 9.5, weight: .bold),
            .foregroundColor: UIColor.white
        ]
        let textSize = (label as NSString).size(withAttributes: attrs)
        let tagRect = CGRect(
            x: rect.minX,
            y: max(0, rect.minY - textSize.height - 4),
            width: textSize.width + 8,
            height: textSize.height + 3
        )
        color.withAlphaComponent(0.75).setFill()
        UIBezierPath(roundedRect: tagRect, cornerRadius: 3).fill()
        (label as NSString).draw(
            at: CGPoint(x: tagRect.minX + 4, y: tagRect.minY + 1.5),
            withAttributes: attrs
        )
        ctx.restoreGState()
    }
}
