import Foundation
import UIKit

struct ExperimentResult: Codable, Sendable {
    let id: String
    let ok: Bool
    let ms: Double?
    let detail: String
    let output: String?
}

/// What is exported: the results plus the environment they were measured in.
struct ResultExport: Codable {
    let exportedAt: String
    let device: String
    let os: String
    let app: String
    let firebaseSDK: String
    let results: [ExperimentResult]
}

@MainActor
final class ResultStore: ObservableObject {
    @Published private(set) var results: [ExperimentResult] = []

    private static var documents: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    }

    /// Working copy: survives the app being closed in the middle of a series of measurements.
    private static var autosaveURL: URL { documents.appendingPathComponent("results-autosave.json") }

    init() {
        if let data = try? Data(contentsOf: Self.autosaveURL),
            let saved = try? JSONDecoder().decode([ExperimentResult].self, from: data)
        {
            results = saved
        }
    }

    /// Results accumulate in the order they were measured; repeating an experiment does not delete the previous one.
    /// Each row ends its `detail` with the time it was saved (`at=`, ISO-8601 in UTC): the environment
    /// in the JSON is the one from the moment of export, and this time says when each row was saved. A series is
    /// saved whole when it finishes: the ten E3 runs share the same time.
    func add(_ r: ExperimentResult) {
        let at = Date.now.formatted(.iso8601)
        results.append(ExperimentResult(id: r.id, ok: r.ok, ms: r.ms, detail: r.detail + "; at=\(at)", output: r.output))
        try? Self.encoder.encode(results).write(to: Self.autosaveURL, options: .atomic)
    }

    /// Discards the results whose id starts with any of the prefixes; the rest stay as they are.
    func remove(idPrefixes: [String]) {
        results.removeAll { r in idPrefixes.contains { r.id.hasPrefix($0) } }
        try? Self.encoder.encode(results).write(to: Self.autosaveURL, options: .atomic)
    }

    func clear() {
        results = []
        try? FileManager.default.removeItem(at: Self.autosaveURL)
    }

    /// Writes `ios-models-<date>.json` in Documents, to share, and returns its URL.
    func exportJSON() throws -> URL {
        let day = Date.now.formatted(.iso8601.year().month().day().dateSeparator(.dash))
        let export = ResultExport(
            exportedAt: Date.now.formatted(.iso8601),
            device: Self.deviceModel,
            os: "iOS \(UIDevice.current.systemVersion)",
            app: Bundle.main.bundleIdentifier ?? "",
            firebaseSDK: ModelExperiments.firebaseVersion,
            results: results
        )
        let url = Self.documents.appendingPathComponent("ios-models-\(day).json")
        try Self.encoder.encode(export).write(to: url, options: .atomic)
        return url
    }

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return e
    }()

    /// Hardware identifier, for example `iPhone17,3`.
    private static var deviceModel: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
