import Foundation
import UIKit
import Darwin

struct DeviceSnapshot {
    let deviceIdentifier: String
    let systemVersion: String
    let appVersion: String
    let maxRefreshRate: Int
    let isUnsandboxed: Bool
    let thermalStateText: String
    let memoryUsedMB: Double
}

enum DeviceEnvironment {

    static func machineIdentifier() -> String {
        var systemInfo = utsname()
        uname(&systemInfo)
        let mirror = Mirror(reflecting: systemInfo.machine)
        let identifier = mirror.children.reduce(into: "") { result, element in
            guard let value = element.value as? Int8, value != 0 else { return }
            result.append(String(UnicodeScalar(UInt8(value))))
        }
        return identifier.isEmpty ? UIDevice.current.model : identifier
    }

    static func checkUnsandboxedEnvironment() -> Bool {
        // Khi cài qua TrollStore với entitlements no-sandbox, tiến trình có thể đọc được ngoài container
        let fm = FileManager.default
        let canReadMobile = fm.isReadableFile(atPath: "/var/mobile/Library")
        let canListApplications = (try? fm.contentsOfDirectory(atPath: "/var/containers/Bundle/Application")) != nil
        return canReadMobile || canListApplications
    }

    static func currentMemoryMB() -> Double {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size) / 4
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
            }
        }
        guard result == KERN_SUCCESS else { return 0 }
        return Double(info.resident_size) / (1024.0 * 1024.0)
    }

    static func thermalStateDescription() -> String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "Bình thường"
        case .fair: return "Ấm nhẹ"
        case .serious: return "Nóng"
        case .critical: return "Quá nhiệt"
        @unknown default: return "Không xác định"
        }
    }

    static func captureSnapshot() -> DeviceSnapshot {
        let info = Bundle.main.infoDictionary
        let shortVersion = info?["CFBundleShortVersionString"] as? String ?? "1.0.0"
        let buildNumber = info?["CFBundleVersion"] as? String ?? "1"
        return DeviceSnapshot(
            deviceIdentifier: machineIdentifier(),
            systemVersion: UIDevice.current.systemVersion,
            appVersion: "\(shortVersion) (\(buildNumber))",
            maxRefreshRate: UIScreen.main.maximumFramesPerSecond,
            isUnsandboxed: checkUnsandboxedEnvironment(),
            thermalStateText: thermalStateDescription(),
            memoryUsedMB: currentMemoryMB()
        )
    }
}
