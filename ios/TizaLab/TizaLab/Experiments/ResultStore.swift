import Foundation
import UIKit

struct ExperimentResult: Codable, Sendable {
    let id: String
    let ok: Bool
    let ms: Double?
    let detail: String
    let output: String?
}

/// Lo que se exporta: los resultados más el entorno en el que se midieron.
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

    /// Copia de trabajo: sobrevive a un cierre de la app en medio de una serie de mediciones.
    private static var autosaveURL: URL { documents.appendingPathComponent("results-autosave.json") }

    init() {
        if let data = try? Data(contentsOf: Self.autosaveURL),
            let saved = try? JSONDecoder().decode([ExperimentResult].self, from: data)
        {
            results = saved
        }
    }

    /// Los resultados se acumulan en el orden en que se midieron; repetir un experimento no borra el anterior.
    /// Cada fila lleva al final de `detail` la hora en que se guardó (`at=`, ISO-8601 en UTC): el entorno
    /// del JSON es el del momento de exportar, y esta hora dice cuándo se guardó cada fila. Una serie se
    /// guarda entera al terminar: las diez corridas de E3 comparten la misma hora.
    func add(_ r: ExperimentResult) {
        let at = Date.now.formatted(.iso8601)
        results.append(ExperimentResult(id: r.id, ok: r.ok, ms: r.ms, detail: r.detail + "; at=\(at)", output: r.output))
        try? Self.encoder.encode(results).write(to: Self.autosaveURL, options: .atomic)
    }

    /// Descarta los resultados cuyo id empieza con alguno de los prefijos; el resto queda como está.
    func remove(idPrefixes: [String]) {
        results.removeAll { r in idPrefixes.contains { r.id.hasPrefix($0) } }
        try? Self.encoder.encode(results).write(to: Self.autosaveURL, options: .atomic)
    }

    func clear() {
        results = []
        try? FileManager.default.removeItem(at: Self.autosaveURL)
    }

    /// Escribe `ios-models-<fecha>.json` en Documents, para compartir, y devuelve su URL.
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

    /// Identificador de hardware, por ejemplo `iPhone17,3`.
    private static var deviceModel: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
