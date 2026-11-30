import UIKit
import QuartzCore

/// Bộ điều khiển vẽ HUD trực tiếp lên màn hình hệ thống bằng CAShapeLayer + CADisplayLink (60 FPS).
final class HUDRenderController: UIViewController {

    private let lineLayer = CAShapeLayer()
    private let boxLayer = CAShapeLayer()
    private let statusPillLayer = CAShapeLayer()
    private let statusTextLayer = CATextLayer()
    private var labelLayers: [CATextLayer] = []

    private var displayLink: CADisplayLink?
    private var config: HUDOverlayConfig = .loadFromDisk()

    private let startDate = Date()
    private var lastTimestamp: CFTimeInterval = 0
    private var fpsSampleStart: CFTimeInterval = 0
    private var fpsFrameCount: Int = 0
    private var phase: CGFloat = 0

    private(set) var currentFPS: Double = 60.0
    private(set) var totalFrames: UInt64 = 0

    private let maxDemoTargets = 3

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.isOpaque = false
        view.isUserInteractionEnabled = false

        setupLayers()
        applyConfig(config)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        lineLayer.frame = bounds
        boxLayer.frame = bounds
        updateStatusBadgeLayout(in: bounds)
    }

    deinit {
        stopRendering()
    }

    private func setupLayers() {
        lineLayer.fillColor = UIColor.clear.cgColor
        lineLayer.lineCap = .round
        lineLayer.lineJoin = .round
        view.layer.addSublayer(lineLayer)

        boxLayer.fillColor = UIColor.clear.cgColor
        boxLayer.lineCap = .square
        boxLayer.lineJoin = .miter
        view.layer.addSublayer(boxLayer)

        statusPillLayer.fillColor = UIColor.black.withAlphaComponent(0.68).cgColor
        statusPillLayer.lineWidth = 1.0
        view.layer.addSublayer(statusPillLayer)

        statusTextLayer.font = UIFont.monospacedSystemFont(ofSize: 10.5, weight: .bold)
        statusTextLayer.fontSize = 10.5
        statusTextLayer.alignmentMode = .center
        statusTextLayer.contentsScale = UIScreen.main.scale
        view.layer.addSublayer(statusTextLayer)

        for _ in 0..<maxDemoTargets {
            let textLayer = CATextLayer()
            textLayer.font = UIFont.monospacedSystemFont(ofSize: 10, weight: .bold)
            textLayer.fontSize = 10
            textLayer.alignmentMode = .center
            textLayer.cornerRadius = 4
            textLayer.masksToBounds = true
            textLayer.contentsScale = UIScreen.main.scale
            view.layer.addSublayer(textLayer)
            labelLayers.append(textLayer)
        }
    }

    func applyConfig(_ newConfig: HUDOverlayConfig) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.config = newConfig

            let rgb = newConfig.colorPreset.rgb
            let accentColor = UIColor(red: rgb.r, green: rgb.g, blue: rgb.b, alpha: 0.92)
            let lineColor = UIColor(red: rgb.r, green: rgb.g, blue: rgb.b, alpha: 0.58)
            let width = CGFloat(max(1.0, min(6.0, newConfig.strokeWidth)))

            CATransaction.begin()
            CATransaction.setDisableActions(true)

            let visible = newConfig.enabled
            self.view.isHidden = !visible
            self.boxLayer.isHidden = !visible || !newConfig.showBoxes
            self.lineLayer.isHidden = !visible || !newConfig.showLines

            self.boxLayer.strokeColor = accentColor.cgColor
            self.boxLayer.lineWidth = width

            self.lineLayer.strokeColor = lineColor.cgColor
            self.lineLayer.lineWidth = max(1.0, width * 0.7)

            self.statusPillLayer.strokeColor = accentColor.withAlphaComponent(0.75).cgColor
            self.statusTextLayer.foregroundColor = accentColor.cgColor

            for layer in self.labelLayers {
                layer.isHidden = !visible || !newConfig.showLabels
                layer.backgroundColor = accentColor.withAlphaComponent(0.80).cgColor
                layer.foregroundColor = UIColor.black.cgColor
            }

            CATransaction.commit()
        }
    }

    func startRendering() {
        guard displayLink == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(onDisplayLink(_:)))
        if #available(iOS 15.0, *) {
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
        } else {
            link.preferredFramesPerSecond = 60
        }
        lastTimestamp = 0
        fpsSampleStart = 0
        fpsFrameCount = 0
        link.add(to: .main, forMode: .common)
        displayLink = link
    }

    func stopRendering() {
        displayLink?.invalidate()
        displayLink = nil
    }

    var uptimeSeconds: Int {
        Int(Date().timeIntervalSince(startDate))
    }

    private func updateStatusBadgeLayout(in bounds: CGRect) {
        let topSafe = max(view.safeAreaInsets.top, 44)
        let pillWidth: CGFloat = min(296, bounds.width - 24)
        let pillHeight: CGFloat = 22
        let pillRect = CGRect(
            x: (bounds.width - pillWidth) / 2.0,
            y: topSafe + 2,
            width: pillWidth,
            height: pillHeight
        )
        statusPillLayer.path = UIBezierPath(roundedRect: pillRect, cornerRadius: 11).cgPath
        statusTextLayer.frame = CGRect(
            x: pillRect.minX + 6,
            y: pillRect.minY + 4,
            width: pillRect.width - 12,
            height: pillRect.height - 6
        )
    }

    @objc private func onDisplayLink(_ link: CADisplayLink) {
        let now = link.timestamp
        if lastTimestamp > 0 {
            let dt = now - lastTimestamp
            phase += CGFloat(dt) * 1.35
            if phase > .pi * 200 {
                phase.formTruncatingRemainder(dividingBy: .pi * 2)
            }
        }
        lastTimestamp = now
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
        }

        renderFrame()
    }

    private func renderFrame() {
        guard config.enabled else { return }

        let bounds = view.bounds
        guard bounds.width > 0, bounds.height > 0 else { return }

        let topAnchor = CGPoint(x: bounds.midX, y: max(view.safeAreaInsets.top, 44) + 26)
        let boxPath = UIBezierPath()
        let linePath = UIBezierPath()

        let demoSpecs: [(baseX: CGFloat, baseY: CGFloat, ampX: CGFloat, ampY: CGFloat, freq: CGFloat, dist: Int)] = [
            (0.28, 0.34, 46, 24, 1.0, 42),
            (0.68, 0.48, 52, 30, 1.35, 86),
            (0.48, 0.68, 64, 22, 0.85, 134)
        ]

        CATransaction.begin()
        CATransaction.setDisableActions(true)

        let mins = uptimeSeconds / 60
        let secs = uptimeSeconds % 60
        let timeString = String(format: "%02d:%02d", mins, secs)
        statusTextLayer.string = String(
            format: "HUD LIVE • %.0f FPS • %@ • #%llu",
            currentFPS,
            timeString,
            totalFrames
        )

        for (index, spec) in demoSpecs.enumerated() {
            let cx = bounds.width * spec.baseX + cos(phase * spec.freq + CGFloat(index) * 1.4) * spec.ampX
            let cy = bounds.height * spec.baseY + sin(phase * spec.freq * 1.2 + CGFloat(index)) * spec.ampY
            let boxW: CGFloat = 56
            let boxH: CGFloat = 88
            let rect = CGRect(x: cx - boxW / 2, y: cy - boxH / 2, width: boxW, height: boxH)

            if config.showBoxes {
                boxPath.append(UIBezierPath(rect: rect))
            }

            if config.showLines {
                linePath.move(to: topAnchor)
                linePath.addLine(to: CGPoint(x: rect.midX, y: rect.minY))
            }

            if index < labelLayers.count {
                let label = labelLayers[index]
                label.isHidden = !config.showLabels
                if config.showLabels {
                    let dynamicDist = spec.dist + Int(sin(phase + CGFloat(index)) * 6)
                    label.string = "M\(index + 1) • \(dynamicDist)m"
                    label.frame = CGRect(
                        x: rect.midX - 38,
                        y: max(0, rect.minY - 18),
                        width: 76,
                        height: 15
                    )
                }
            }
        }

        if config.showBoxes {
            boxLayer.path = boxPath.cgPath
        } else {
            boxLayer.path = nil
        }

        if config.showLines {
            lineLayer.path = linePath.cgPath
        } else {
            lineLayer.path = nil
        }

        CATransaction.commit()
    }
}
