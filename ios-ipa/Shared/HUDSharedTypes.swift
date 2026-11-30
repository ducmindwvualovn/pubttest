import Foundation
import CoreGraphics

enum HUDIPCConstants {
    static let host = "127.0.0.1"
    static let port: UInt16 = 47821
    static let configFilePath = "/tmp/hud_overlay_config.json"
    static let pidFilePath = "/tmp/hud_overlay_daemon.pid"
    static let daemonExecutableName = "hud-daemon"
}

enum HUDColorPreset: String, Codable, CaseIterable {
    case neonGreen = "green"
    case cyberCyan = "cyan"
    case amberYellow = "yellow"
    case crimsonRed = "red"
    case electricViolet = "violet"

    var displayName: String {
        switch self {
        case .neonGreen: return "Xanh lá"
        case .cyberCyan: return "Xanh ngọc"
        case .amberYellow: return "Vàng"
        case .crimsonRed: return "Đỏ"
        case .electricViolet: return "Tím"
        }
    }

    var rgb: (r: CGFloat, g: CGFloat, b: CGFloat) {
        switch self {
        case .neonGreen: return (0.18, 0.90, 0.45)
        case .cyberCyan: return (0.15, 0.85, 0.96)
        case .amberYellow: return (1.00, 0.80, 0.20)
        case .crimsonRed: return (1.00, 0.28, 0.34)
        case .electricViolet: return (0.72, 0.45, 1.00)
        }
    }
}

struct HUDOverlayConfig: Codable, Equatable {
    var enabled: Bool
    var showBoxes: Bool
    var showLines: Bool
    var showLabels: Bool
    var strokeWidth: Double
    var colorPreset: HUDColorPreset

    static let `default` = HUDOverlayConfig(
        enabled: true,
        showBoxes: true,
        showLines: true,
        showLabels: true,
        strokeWidth: 2.0,
        colorPreset: .neonGreen
    )

    static func loadFromDisk() -> HUDOverlayConfig {
        let url = URL(fileURLWithPath: HUDIPCConstants.configFilePath)
        guard let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(HUDOverlayConfig.self, from: data) else {
            return .default
        }
        return decoded
    }

    func saveToDisk() {
        let url = URL(fileURLWithPath: HUDIPCConstants.configFilePath)
        guard let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

enum HUDCommandType: String, Codable {
    case ping
    case getStatus = "get_status"
    case updateConfig = "update_config"
    case stop
}

struct HUDIPCRequest: Codable {
    let command: HUDCommandType
    let config: HUDOverlayConfig?
}

struct HUDLogMessage: Codable {
    let level: String
    let message: String
    let timestamp: TimeInterval
}

struct HUDIPCResponse: Codable {
    let ok: Bool
    let pid: Int32
    let active: Bool
    let fps: Double
    let frameCount: UInt64
    let uptimeSeconds: Int
    let config: HUDOverlayConfig
    let logs: [HUDLogMessage]
    let note: String?
}
