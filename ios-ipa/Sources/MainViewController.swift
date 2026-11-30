import UIKit

final class MainViewController: UIViewController {

    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()

    // Thông tin thiết bị / phiên
    private let deviceInfoLabel = UILabel()
    private let sessionMetricsLabel = UILabel()
    private let statusBadgeLabel = UILabel()

    // Điều khiển
    private let overlaySwitch = UISwitch()
    private let diagnosticsSwitch = UISwitch()
    private let selfCheckButton = UIButton(type: .system)

    // Log chẩn đoán
    private let logTextView = UITextView()
    private let clearLogButton = UIButton(type: .system)
    private let copyLogButton = UIButton(type: .system)

    private var sessionStart = Date()
    private var uiRefreshTimer: Timer?

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        bindCallbacks()
        refreshDeviceInfo()
        DiagnosticLogger.shared.log(.ok, "Giao diện chính sẵn sàng trên iOS \(UIDevice.current.systemVersion)")
        OverlayManager.shared.runSingleDiagnosticCheck()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        uiRefreshTimer?.invalidate()
        uiRefreshTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.refreshDeviceInfo()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        uiRefreshTimer?.invalidate()
        uiRefreshTimer = nil
    }

    private func setupUI() {
        view.backgroundColor = UIColor(red: 0.06, green: 0.07, blue: 0.09, alpha: 1.0)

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
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -16)
        ])

        contentStack.addArrangedSubview(buildHeaderCard())
        contentStack.addArrangedSubview(buildDeviceCard())
        contentStack.addArrangedSubview(buildControlCard())
        contentStack.addArrangedSubview(buildLogCard())
    }

    private func makeCardView() -> UIView {
        let card = UIView()
        card.backgroundColor = UIColor(red: 0.11, green: 0.13, blue: 0.17, alpha: 1.0)
        card.layer.cornerRadius = 12
        card.layer.borderWidth = 1
        card.layer.borderColor = UIColor.white.withAlphaComponent(0.08).cgColor
        return card
    }

    private func buildHeaderCard() -> UIView {
        let card = makeCardView()
        let titleLabel = UILabel()
        titleLabel.text = "StageOverlay • iOS 15.2"
        titleLabel.font = .systemFont(ofSize: 19, weight: .bold)
        titleLabel.textColor = .white

        statusBadgeLabel.text = "TẠM DỪNG"
        statusBadgeLabel.font = .monospacedSystemFont(ofSize: 11, weight: .bold)
        statusBadgeLabel.textColor = .systemOrange
        statusBadgeLabel.textAlignment = .right

        let row = UIStackView(arrangedSubviews: [titleLabel, statusBadgeLabel])
        row.axis = .horizontal
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(row)

        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12)
        ])
        return card
    }

    private func buildDeviceCard() -> UIView {
        let card = makeCardView()

        let sectionTitle = UILabel()
        sectionTitle.text = "THÔNG TIN THIẾT BỊ & PHIÊN"
        sectionTitle.font = .systemFont(ofSize: 11, weight: .bold)
        sectionTitle.textColor = .systemCyan

        deviceInfoLabel.numberOfLines = 0
        deviceInfoLabel.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        deviceInfoLabel.textColor = UIColor.white.withAlphaComponent(0.9)

        sessionMetricsLabel.numberOfLines = 0
        sessionMetricsLabel.font = .monospacedSystemFont(ofSize: 12, weight: .medium)
        sessionMetricsLabel.textColor = .systemGreen

        let stack = UIStackView(arrangedSubviews: [sectionTitle, deviceInfoLabel, sessionMetricsLabel])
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

    private func buildControlCard() -> UIView {
        let card = makeCardView()

        let sectionTitle = UILabel()
        sectionTitle.text = "ĐIỀU KHIỂN OVERLAY & DỊCH VỤ"
        sectionTitle.font = .systemFont(ofSize: 11, weight: .bold)
        sectionTitle.textColor = .systemCyan

        overlaySwitch.onTintColor = .systemGreen
        overlaySwitch.addTarget(self, action: #selector(onOverlaySwitchChanged(_:)), for: .valueChanged)

        diagnosticsSwitch.onTintColor = .systemBlue
        diagnosticsSwitch.addTarget(self, action: #selector(onDiagnosticsSwitchChanged(_:)), for: .valueChanged)

        let overlayRow = makeToggleRow(title: "Lớp Overlay (Pass-Through)", subtitle: "Không chặn cảm ứng • Kiểm tra mượt FPS", toggle: overlaySwitch)
        let diagRow = makeToggleRow(title: "Dịch vụ kiểm tra (Diagnostics)", subtitle: "Giám sát FPS, RAM, nhiệt độ mỗi 3s", toggle: diagnosticsSwitch)

        selfCheckButton.setTitle("Chạy kiểm tra nhanh", for: .normal)
        selfCheckButton.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        selfCheckButton.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.22)
        selfCheckButton.setTitleColor(.systemBlue, for: .normal)
        selfCheckButton.layer.cornerRadius = 8
        selfCheckButton.heightAnchor.constraint(equalToConstant: 38).isActive = true
        selfCheckButton.addTarget(self, action: #selector(onSelfCheckTapped), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [sectionTitle, overlayRow, diagRow, selfCheckButton])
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

    private func makeToggleRow(title: String, subtitle: String, toggle: UISwitch) -> UIView {
        let titleLabel = UILabel()
        titleLabel.text = title
        titleLabel.font = .systemFont(ofSize: 14, weight: .semibold)
        titleLabel.textColor = .white

        let subLabel = UILabel()
        subLabel.text = subtitle
        subLabel.font = .systemFont(ofSize: 11.5, weight: .regular)
        subLabel.textColor = UIColor.white.withAlphaComponent(0.6)

        let textStack = UIStackView(arrangedSubviews: [titleLabel, subLabel])
        textStack.axis = .vertical
        textStack.spacing = 2

        let row = UIStackView(arrangedSubviews: [textStack, toggle])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 10
        return row
    }

    private func buildLogCard() -> UIView {
        let card = makeCardView()

        let sectionTitle = UILabel()
        sectionTitle.text = "LOG CHẨN ĐOÁN TRỰC TIẾP"
        sectionTitle.font = .systemFont(ofSize: 11, weight: .bold)
        sectionTitle.textColor = .systemCyan

        clearLogButton.setTitle("Xóa log", for: .normal)
        clearLogButton.titleLabel?.font = .systemFont(ofSize: 12.5, weight: .semibold)
        clearLogButton.setTitleColor(.systemRed, for: .normal)
        clearLogButton.addTarget(self, action: #selector(onClearLogTapped), for: .touchUpInside)

        copyLogButton.setTitle("Sao chép log", for: .normal)
        copyLogButton.titleLabel?.font = .systemFont(ofSize: 12.5, weight: .semibold)
        copyLogButton.setTitleColor(.systemGreen, for: .normal)
        copyLogButton.addTarget(self, action: #selector(onCopyLogTapped), for: .touchUpInside)

        let headerRow = UIStackView(arrangedSubviews: [sectionTitle, UIView(), copyLogButton, clearLogButton])
        headerRow.axis = .horizontal
        headerRow.alignment = .center
        headerRow.spacing = 12

        logTextView.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1.0)
        logTextView.layer.cornerRadius = 8
        logTextView.layer.borderWidth = 1
        logTextView.layer.borderColor = UIColor.white.withAlphaComponent(0.06).cgColor
        logTextView.isEditable = false
        logTextView.isSelectable = true
        logTextView.font = .monospacedSystemFont(ofSize: 11.5, weight: .regular)
        logTextView.textContainerInset = UIEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)
        logTextView.heightAnchor.constraint(equalToConstant: 260).isActive = true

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

    private func bindCallbacks() {
        DiagnosticLogger.shared.onChange = { [weak self] entries in
            self?.renderLogs(entries)
        }
        DiagnosticLogger.shared.snapshot { [weak self] entries in
            self?.renderLogs(entries)
        }

        OverlayManager.shared.onMetricsChanged = { [weak self] _ in
            self?.refreshDeviceInfo()
        }
        OverlayManager.shared.onStateChanged = { [weak self] in
            self?.updateStatusBadge()
        }
        updateStatusBadge()
    }

    private func updateStatusBadge() {
        let manager = OverlayManager.shared
        overlaySwitch.setOn(manager.isOverlayEnabled, animated: true)
        diagnosticsSwitch.setOn(manager.isDiagnosticsEnabled, animated: true)

        if manager.isOverlayEnabled && manager.isDiagnosticsEnabled {
            statusBadgeLabel.text = "OVERLAY + KIỂM TRA"
            statusBadgeLabel.textColor = .systemGreen
        } else if manager.isOverlayEnabled {
            statusBadgeLabel.text = "OVERLAY ĐANG CHẠY"
            statusBadgeLabel.textColor = .systemGreen
        } else if manager.isDiagnosticsEnabled {
            statusBadgeLabel.text = "ĐANG KIỂM TRA"
            statusBadgeLabel.textColor = .systemBlue
        } else {
            statusBadgeLabel.text = "TẠM DỪNG"
            statusBadgeLabel.textColor = .systemOrange
        }
    }

    private func refreshDeviceInfo() {
        let snap = DeviceEnvironment.captureSnapshot()
        let uptime = Int(Date().timeIntervalSince(sessionStart))
        let trollText = snap.isUnsandboxed ? "Unsandboxed (TrollStore OK)" : "Sandboxed (Giới hạn)"

        deviceInfoLabel.text = [
            "Thiết bị : \(snap.deviceIdentifier) • iOS \(snap.systemVersion)",
            "Phiên bản: \(snap.appVersion) • Màn hình tối đa \(snap.maxRefreshRate) Hz",
            "Quyền    : \(trollText)",
            "Nhiệt độ : \(snap.thermalStateText) • RAM: \(String(format: "%.1f", snap.memoryUsedMB)) MB"
        ].joined(separator: "\n")

        let metrics = OverlayManager.shared.latestMetrics
        let fpsText = metrics.fps > 0 ? String(format: "%.1f FPS (%.2f ms)", metrics.fps, metrics.frameTimeMs) : "Chưa bật Overlay"
        sessionMetricsLabel.text = "Phiên: \(uptime)s • Khung hình: \(metrics.totalFrames) • Drop: \(metrics.droppedFrames) • \(fpsText)"
    }

    private func renderLogs(_ entries: [DiagnosticLogEntry]) {
        let attributed = NSMutableAttributedString()
        let font = UIFont.monospacedSystemFont(ofSize: 11.5, weight: .regular)

        for (index, entry) in entries.enumerated() {
            let line = DiagnosticLogger.shared.formattedLine(for: entry)
            let suffix = index < entries.count - 1 ? "\n" : ""

            let color: UIColor
            switch entry.level {
            case .ok:
                color = .systemGreen
            case .warning:
                color = .systemOrange
            case .error:
                color = .systemRed
            }

            let attrLine = NSAttributedString(
                string: line + suffix,
                attributes: [.font: font, .foregroundColor: color]
            )
            attributed.append(attrLine)
        }

        logTextView.attributedText = attributed
        if attributed.length > 0 {
            let bottomRange = NSRange(location: attributed.length - 1, length: 1)
            logTextView.scrollRangeToVisible(bottomRange)
        }
    }

    @objc private func onOverlaySwitchChanged(_ sender: UISwitch) {
        OverlayManager.shared.setOverlayEnabled(sender.isOn)
        refreshDeviceInfo()
    }

    @objc private func onDiagnosticsSwitchChanged(_ sender: UISwitch) {
        OverlayManager.shared.setDiagnosticsEnabled(sender.isOn)
    }

    @objc private func onSelfCheckTapped() {
        DiagnosticLogger.shared.log(.ok, "--- Bắt đầu kiểm tra nhanh ---")
        OverlayManager.shared.runSingleDiagnosticCheck()
        refreshDeviceInfo()
    }

    @objc private func onClearLogTapped() {
        DiagnosticLogger.shared.clear()
    }

    @objc private func onCopyLogTapped() {
        DiagnosticLogger.shared.exportPlainText { text, count in
            guard count > 0 else {
                DiagnosticLogger.shared.log(.warning, "Không có log để sao chép")
                return
            }
            UIPasteboard.general.string = text
            DiagnosticLogger.shared.log(.ok, "Đã sao chép \(count) dòng log vào Clipboard")
        }
    }
}
