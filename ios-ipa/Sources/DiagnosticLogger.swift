import Foundation

enum LogLevel: String {
    case ok = "[OK]"
    case warning = "[CẢNH BÁO]"
    case error = "[LỖI]"
}

struct DiagnosticLogEntry {
    let timestamp: Date
    let level: LogLevel
    let message: String
}

final class DiagnosticLogger {
    static let shared = DiagnosticLogger()

    private let queue = DispatchQueue(label: "com.stagevisualizer.logger", qos: .utility)
    private let maxEntries = 500
    private var entries: [DiagnosticLogEntry] = []

    private lazy var timeFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss.SSS"
        return formatter
    }()

    var onChange: (([DiagnosticLogEntry]) -> Void)?

    private init() {}

    func log(_ level: LogLevel, _ message: String) {
        let entry = DiagnosticLogEntry(timestamp: Date(), level: level, message: message)
        queue.async { [weak self] in
            guard let self = self else { return }
            self.entries.append(entry)
            if self.entries.count > self.maxEntries {
                self.entries.removeFirst(self.entries.count - self.maxEntries)
            }
            let snapshot = self.entries
            DispatchQueue.main.async {
                self.onChange?(snapshot)
            }
        }
    }

    func clear() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.entries.removeAll()
            DispatchQueue.main.async {
                self.onChange?([])
            }
        }
    }

    func formattedLine(for entry: DiagnosticLogEntry) -> String {
        let time = timeFormatter.string(from: entry.timestamp)
        return "\(time) \(entry.level.rawValue) \(entry.message)"
    }

    func snapshot(completion: @escaping ([DiagnosticLogEntry]) -> Void) {
        queue.async { [weak self] in
            let current = self?.entries ?? []
            DispatchQueue.main.async {
                completion(current)
            }
        }
    }

    func exportPlainText(completion: @escaping (String, Int) -> Void) {
        queue.async { [weak self] in
            guard let self = self else {
                DispatchQueue.main.async { completion("", 0) }
                return
            }
            let lines = self.entries.map { self.formattedLine(for: $0) }
            let text = lines.joined(separator: "\n")
            let count = lines.count
            DispatchQueue.main.async {
                completion(text, count)
            }
        }
    }
}
