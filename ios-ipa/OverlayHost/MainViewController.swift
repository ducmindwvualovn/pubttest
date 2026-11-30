import UIKit

final class MainViewController: UIViewController {

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()

    // Header & Device Info
    private let statusBadgeLabel = UILabel()
    private let deviceInfoLabel = UILabel()
    private let daemonMetricsLabel = UILabel()

    // Service Control
    private let toggleServiceButton = UIButton(type: .system)

    // Customization Controls
    private let boxesSwitch = UISwitch()
    private let linesSwitch = UISwitch()
    private let labelsSwitch = UISwitch()
    private let strokeSlider = UISlider()
    private let strokeValueLabel = UILabel()
    private let colorSegmented = UISegmentedControl(items: HUDColorPreset.allCases.map { $0.displayName })

    // Live Diagnostics
    private let logTextView = UITextView()
    private let copyLogButton = UIButton(type: .system)
    private let clearLogButton = UIButton(type: .system)

    private var config = HUDOverlayConfig.loadFromDisk()
    private var uiRefreshTimer: Timer?
    private var isDaemonRunning = false

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        syncControlsWithConfig()
        bindCallbacks()
        refreshDeviceInfo()

        let snap = DeviceEnvironment.captureSnapshot()
        if snap.isUnsandboxed {
            DiagnosticLogger.shared.log(.ok, "Môi trường TrollStore hợp lệ (unsandboxed) trên iOS \(snap.systemVersion)")
        } else {
            DiagnosticLogger.shared.log(.warning, "Tiến trình đang bị sandbox giới hạn (kiểm tra entitlements TrollStore)")
        }

        DaemonController.shared.startPolling()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        uiRefreshTimer?.invalidate()
        uiRefreshTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            self?.refreshDeviceInfo()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        uiRefreshTimer?.invalidate()
        uiRefreshTimer = nil
    }

    private func setupUI() {
        view.backgroundColor = UIColor(red: 0.05, green: 0.06, blue: 0.08, alpha: 1.0)

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = true
        view.addSubview(scrollView)

        contentStack.axis = .vertical
        contentStack.spacing = 12
        contentStack.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(contentStack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 14),
            contentStack.leadingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.leadingAnchor, constant: 14),
            contentStack.trailingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.trailingAnchor, constant: -14),
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -18)
        ])

        contentStack.addArrangedSubview(buildHeaderCard())
        contentStack.addArrangedSubview(buildDeviceCard())
        contentStack.addArrangedSubview(buildServiceControlCard())
        contentStack.addArrangedSubview(buildCustomizationCard())
        contentStack.addArrangedSubview(buildDiagnosticsCard())
    }

    private func makeCard() -> UIView {
        let card = UIView()
        card.backgroundColor = UIColor(red: 0.10, green: 0.12, blue: 0.16, alpha: 1.0)
        card.layer.cornerRadius = 14
        card.layer.borderWidth = 1
        card.layer.borderColor = UIColor.white.withAlphaComponent(0.08).cgColor
        return card
    }

    private func makeSectionTitle(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .systemFont(ofSize: 11, weight: .bold)
        label.textColor = .systemCyan
        return label
    }

    private func buildHeaderCard() -> UIView {
        let card = makeCard()

        let titleLabel = UILabel()
        titleLabel.text = "OverlayHost"
        titleLabel.font = .systemFont(ofSize: 20, weight: .bold)
        titleLabel.textColor = .white

        let subtitleLabel = UILabel()
        subtitleLabel.text = "2-Process HUD • iOS 15.2"
        subtitleLabel.font = .systemFont(ofSize: 12, weight: .medium)
        subtitleLabel.textColor = UIColor.white.withAlphaComponent(0.6)

        let titleStack = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel])
        titleStack.axis = .vertical
        titleStack.spacing = 2

        statusBadgeLabel.text = "ĐÃ DỪNG"
        statusBadgeLabel.font = .monospacedSystemFont(ofSize: 11, weight: .bold)
        statusBadgeLabel.textColor = .systemOrange
        statusBadgeLabel.textAlignment = .right

        let row = UIStackView(arrangedSubviews: [titleStack, statusBadgeLabel])
        row.axis = .horizontal
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: card.topAnchor, constant: 14),
            row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -14)
        ])
        return card
    }

    private func buildDeviceCard() -> UIView {
        let card = makeCard()
        let title = makeSectionTitle("THÔNG TIN THIẾT BỊ")

        deviceInfoLabel.numberOfLines = 0
        deviceInfoLabel.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        deviceInfoLabel.textColor = UIColor.white.withAlphaComponent(0.9)

        daemonMetricsLabel.numberOfLines = 0
        daemonMetricsLabel.font = .monospacedSystemFont(ofSize: 12, weight: .semibold)
        daemonMetricsLabel.textColor = .systemGreen

        let stack = UIStackView(arrangedSubviews: [title, deviceInfoLabel, daemonMetricsLabel])
        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12)
        ])
        return card
    }

    private func buildServiceControlCard() -> UIView {
        let card = makeCard()
        let title = makeSectionTitle("DỊCH VỤ HUD ĐỘC LẬP (hud-daemon)")

        toggleServiceButton.setTitle("Enable Overlay", for: .normal)
        toggleServiceButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .bold)
        toggleServiceButton.setTitleColor(.black, for: .normal)
        toggleServiceButton.backgroundColor = .systemGreen
        toggleServiceButton.layer.cornerRadius = 10
        toggleServiceButton.heightAnchor.constraint(equalToConstant: 46).isActive = true
        toggleServiceButton.addTarget(self, action: #selector(onToggleServiceTapped), for: .touchUpInside)

        let hintLabel = UILabel()
        hintLabel.text = "Khi bật, hud-daemon chạy độc lập qua posix_spawn và tiếp tục vẽ đè lên toàn màn hình kể cả khi thoát app."
        hintLabel.font = .systemFont(ofSize: 11.5, weight: .regular)
        hintLabel.textColor = UIColor.white.withAlphaComponent(0.6)
        hintLabel.numberOfLines = 0

        let stack = UIStackView(arrangedSubviews: [title, toggleServiceButton, hintLabel])
        stack.axis = .vertical
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12)
        ])
        return card
    }

    private func buildCustomizationCard() -> UIView {
        let card = makeCard()
        let title = makeSectionTitle("TÙY CHỈNH LỚP HIỂN THỊ")

        boxesSwitch.onTintColor = .systemGreen
        boxesSwitch.addTarget(self, action: #selector(onCustomizationChanged), for: .valueChanged)

        linesSwitch.onTintColor = .systemGreen
        linesSwitch.addTarget(self, action: #selector(onCustomizationChanged), for: .valueChanged)

        labelsSwitch.onTintColor = .systemGreen
        labelsSwitch.addTarget(self, action: #selector(onCustomizationChanged), for: .valueChanged)

        strokeSlider.minimumValue = 1.0
        strokeSlider.maximumValue = 5.0
        strokeSlider.tintColor = .systemCyan
        strokeSlider.addTarget(self, action: #selector(onStrokeSliderChanged), for: .valueChanged)

        strokeValueLabel.font = .monospacedSystemFont(ofSize: 12, weight: .bold)
        strokeValueLabel.textColor = .white
        strokeValueLabel.textAlignment = .right
        strokeValueLabel.widthAnchor.constraint(equalToConstant: 48).isActive = true

        let strokeHeader = UIStackView(arrangedSubviews: [
            makeRowLabel("Độ dày nét"),
            strokeValueLabel
        ])
        strokeHeader.axis = .horizontal
        strokeHeader.alignment = .center

        colorSegmented.selectedSegmentTintColor = .systemCyan
        colorSegmented.setTitleTextAttributes([.foregroundColor: UIColor.white], for: .normal)
        colorSegmented.setTitleTextAttributes([.foregroundColor: UIColor.black], for: .selected)
        colorSegmented.addTarget(self, action: #selector(onCustomizationChanged), for: .valueChanged)

        let stack = UIStackView(arrangedSubviews: [
            title,
            makeSwitchRow(title: "Khung mục tiêu (Bounding Box)", toggle: boxesSwitch),
            makeSwitchRow(title: "Đường nối từ đỉnh màn hình", toggle: linesSwitch),
            makeSwitchRow(title: "Nhãn khoảng cách", toggle: labelsSwitch),
            strokeHeader,
            strokeSlider,
            makeRowLabel("Màu sắc lớp vẽ"),
            colorSegmented
        ])
        stack.axis = .vertical
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12)
        ])
        return card
    }

    private func buildDiagnosticsCard() -> UIView {
        let card = makeCard()
        let title = makeSectionTitle("CHẨN ĐOÁN HỆ THỐNG LIVE")

        copyLogButton.setTitle("Sao chép Log", for: .normal)
        copyLogButton.titleLabel?.font = .systemFont(ofSize: 12, weight: .semibold)
        copyLogButton.setTitleColor(.systemCyan, for: .normal)
        copyLogButton.addTarget(self, action: #selector(onCopyLogTapped), for: .touchUpInside)

        clearLogButton.setTitle("Xóa Log", for: .normal)
        clearLogButton.titleLabel?.font = .systemFont(ofSize: 12, weight: .semibold)
        clearLogButton.setTitleColor(.systemOrange, for: .normal)
        clearLogButton.addTarget(self, action: #selector(onClearLogTapped), for: .touchUpInside)

        let headerRow = UIStackView(arrangedSubviews: [title, UIView(), copyLogButton, clearLogButton])
        headerRow.axis = .horizontal
        headerRow.spacing = 12
        headerRow.alignment = .center

        logTextView.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1.0)
        logTextView.textColor = UIColor(red: 0.85, green: 0.90, blue: 0.95, alpha: 1.0)
        logTextView.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        logTextView.isEditable = false
        logTextView.layer.cornerRadius = 8
        logTextView.layer.borderWidth = 1
        logTextView.layer.borderColor = UIColor.white.withAlphaComponent(0.06).cgColor
        logTextView.heightAnchor.constraint(equalToConstant: 210).isActive = true

        let stack = UIStackView(arrangedSubviews: [headerRow, logTextView])
        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12)
        ])
        return card
    }

    private func makeRowLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.textColor = .white
        return label
    }

    private func makeSwitchRow(title: String, toggle: UISwitch) -> UIView {
        let label = makeRowLabel(title)
        let row = UIStackView(arrangedSubviews: [label, toggle])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 8
        return row
    }

    private func syncControlsWithConfig() {
        boxesSwitch.isOn = config.showBoxes
        linesSwitch.isOn = config.showLines
        labelsSwitch.isOn = config.showLabels
        strokeSlider.value = Float(config.strokeWidth)
        strokeValueLabel.text = String(format: "%.1f pt", config.strokeWidth)
        if let idx = HUDColorPreset.allCases.firstIndex(of: config.colorPreset) {
            colorSegmented.selectedSegmentIndex = idx
        } else {
            colorSegmented.selectedSegmentIndex = 0
        }
    }

    private func bindCallbacks() {
        DiagnosticLogger.shared.onChange = { [weak self] entries in
            guard let self = self else { return }
            let text = entries.map { DiagnosticLogger.shared.formattedLine(for: $0) }.joined(separator: "\n")
            self.logTextView.text = text
            if !text.isEmpty {
                let range = NSRange(location: max(0, text.count - 1), length: 1)
                self.logTextView.scrollRangeToVisible(range)
            }
        }

        DaemonController.shared.onTelemetryChanged = { [weak self] telemetry in
            self?.applyTelemetry(telemetry)
        }
    }

    private func refreshDeviceInfo() {
        let snap = DeviceEnvironment.captureSnapshot()
        let sandboxStatus = snap.isUnsandboxed ? "UNSANDBOXED (TrollStore)" : "SANDBOXED"
        deviceInfoLabel.text = """
        Tên máy: \(snap.deviceName) (\(snap.deviceIdentifier))
        Hệ điều hành: iOS \(snap.systemVersion) • \(snap.maxRefreshRate)Hz
        Quyền thực thi: \(sandboxStatus)
        RAM app: \(String(format: "%.1f", snap.memoryUsedMB)) MB • Nhiệt độ: \(snap.thermalStateText)
        """
    }

    private func applyTelemetry(_ telemetry: DaemonTelemetry) {
        isDaemonRunning = telemetry.isRunning

        if telemetry.isRunning {
            let pidText = telemetry.pid.map { "\($0)" } ?? "?"
            statusBadgeLabel.text = "ĐANG CHẠY • PID \(pidText)"
            statusBadgeLabel.textColor = .systemGreen

            toggleServiceButton.setTitle("Disable Overlay", for: .normal)
            toggleServiceButton.backgroundColor = .systemRed
            toggleServiceButton.setTitleColor(.white, for: .normal)

            let fpsText = telemetry.fps > 0 ? String(format: "%.1f FPS", telemetry.fps) : "Đang đo FPS..."
            daemonMetricsLabel.text = "hud-daemon: PID \(pidText) • \(fpsText) • Frames: \(telemetry.frameCount) • Uptime: \(telemetry.uptimeSeconds)s"
            daemonMetricsLabel.textColor = .systemGreen
        } else {
            statusBadgeLabel.text = "ĐÃ DỪNG"
            statusBadgeLabel.textColor = .systemOrange

            toggleServiceButton.setTitle("Enable Overlay", for: .normal)
            toggleServiceButton.backgroundColor = .systemGreen
            toggleServiceButton.setTitleColor(.black, for: .normal)

            daemonMetricsLabel.text = "hud-daemon: Chưa khởi chạy"
            daemonMetricsLabel.textColor = .systemOrange
        }
    }

    @objc private func onToggleServiceTapped() {
        if isDaemonRunning {
            config.enabled = false
            DaemonController.shared.disableOverlay(config: config)
        } else {
            config.enabled = true
            DaemonController.shared.enableOverlay(with: config)
        }
    }

    @objc private func onStrokeSliderChanged() {
        let rounded = (Double(strokeSlider.value) * 2.0).rounded() / 2.0
        strokeValueLabel.text = String(format: "%.1f pt", rounded)
        config.strokeWidth = rounded
        DaemonController.shared.updateConfig(config)
    }

    @objc private func onCustomizationChanged() {
        config.showBoxes = boxesSwitch.isOn
        config.showLines = linesSwitch.isOn
        config.showLabels = labelsSwitch.isOn
        let idx = max(0, min(HUDColorPreset.allCases.count - 1, colorSegmented.selectedSegmentIndex))
        config.colorPreset = HUDColorPreset.allCases[idx]
        DaemonController.shared.updateConfig(config)
    }

    @objc private func onCopyLogTapped() {
        DiagnosticLogger.shared.exportPlainText { [weak self] text, count in
            UIPasteboard.general.string = text
            let alert = UIAlertController(
                title: "Đã sao chép Log",
                message: "Đã sao chép \(count) dòng chẩn đoán vào Clipboard.",
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: "Đóng", style: .default))
            self?.present(alert, animated: true)
        }
    }

    @objc private func onClearLogTapped() {
        DiagnosticLogger.shared.clear()
        DiagnosticLogger.shared.log(.ok, "Đã làm mới bảng chẩn đoán")
    }
}
