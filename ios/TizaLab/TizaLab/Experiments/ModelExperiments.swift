import FirebaseAILogic
import FirebaseAppCheck
import FirebaseCore
import Foundation
import Network
import os

// Every model call goes through Firebase AI Logic. This file does not import FoundationModels:
// the system model is named only with the Firebase SDK types.

enum ModelExperiments {
    /// The model that E1 and E5 measured. It is not the product's pair: since Nov 21, the cloud recipe reads with
    /// `gemini-3.1-flash-lite` the boxes view (reading 1) and with `gemini-3.5-flash-lite` the inverted view
    /// (reading 2), spec §6.4. The names come from Remote Config (`cloud_reader1_models`, `cloud_reader2_models`).
    static let cloudModel = "gemini-3.8-flash"
    /// The secondary when E3 has to run through the hybrid session.
    static let cloudLiteModel = "gemini-3.5-flash-lite"
    /// Value of `rawResponse.modelVersion` when the system model responded.
    static let systemModelVersion = "apple-foundation-models-system-language-model"
    /// Same cap as the web for a cloud call.
    static let cloudTimeout: TimeInterval = 60

    static let notePrompt = """
        Escribí una nota de dos oraciones para la familia de Sofía. Hoy resolvió bien 2 de 3 ejercicios de fracciones. \
        Su error: sumó numeradores y denominadores (respondió 2/5 a 1/2 + 1/3). La semana pasada tuvo el mismo error. \
        Tono cálido y concreto, sin calificar.
        """
    static let shortPrompt = "Explicá en una sola oración qué es una fracción."

    static var firebaseVersion: String { FirebaseVersion() }
    static var isConfigured: Bool { FirebaseApp.app() != nil }

    private static var ai: FirebaseAI { FirebaseAI.firebaseAI(backend: .googleAI()) }

    private static func hybridSession(secondary: String) -> GenerativeModelSession {
        ai.generativeModelSession(
            model: .hybridModel(
                primary: .systemModel(),
                secondary: .geminiModel(name: secondary, requestOptions: RequestOptions(timeout: cloudTimeout))
            )
        )
    }

    /// Session with a single model, the system one: with no secondary, the SDK has nowhere to fall back to.
    private static func localOnlySession() -> GenerativeModelSession {
        ai.generativeModelSession(model: .systemModel())
    }

    private static let localOnlyAPI = "FirebaseAI.generativeModelSession(model: .systemModel())"

    // MARK: - Experiments

    /// E1: hybrid session, system model first and `gemini-3.8-flash` as secondary.
    static func hybridText(prompt: String) async -> ExperimentResult {
        await run(id: "E1", api: "generativeModelSession(model: .hybridModel(primary: .systemModel(), secondary: .geminiModel(name: \"\(cloudModel)\")))") {
            try await hybridSession(secondary: cloudModel).respond(to: prompt)
        }
    }

    /// E2: session with only the system model. `ok` only if the API exists and responds locally.
    static func localOnlySession(prompt: String) async -> ExperimentResult {
        let r = await run(id: "E2", api: localOnlyAPI) { try await localOnlySession().respond(to: prompt) }
        // Without a secondary no other model should be able to respond; if one did, E2 is invalid.
        let local = r.detail.contains("modelVersion=\(systemModelVersion);")
        return ExperimentResult(id: r.id, ok: r.ok && local, ms: r.ms, detail: r.detail, output: r.output)
    }

    /// E3: `runs` runs of the note, each in a new session. It uses E2's local session; if that
    /// session does not respond, it continues through the hybrid one with `gemini-3.5-flash-lite` as secondary
    /// and notes it.
    static func noteLatency(runs: Int) async -> [ExperimentResult] {
        var results: [ExperimentResult] = []
        var useHybrid = false
        for index in 1...max(runs, 1) {
            let id = String(format: "E3-%02d", index)
            let hybrid = useHybrid
            var r = await run(id: id, api: hybrid ? "hybrid, secondary \(cloudLiteModel)" : localOnlyAPI) {
                try await (hybrid ? hybridSession(secondary: cloudLiteModel) : localOnlySession()).respond(to: notePrompt)
            }
            if !r.ok && !useHybrid && index == 1 {
                useHybrid = true
                let localFailure = r.detail
                r = await run(id: id, api: "hybrid, secondary \(cloudLiteModel)") {
                    try await hybridSession(secondary: cloudLiteModel).respond(to: notePrompt)
                }
                r = ExperimentResult(
                    id: id, ok: r.ok, ms: r.ms,
                    detail: r.detail + " The local session of E2 failed and E3 runs through the hybrid one: [\(localFailure)]",
                    output: r.output)
            }
            results.append(r)
        }
        return results
    }

    /// E5a: text to `gemini-3.8-flash`, with App Check enforced.
    static func cloudText() async -> ExperimentResult {
        await runCloud(id: "E5a", parts: ["Respondé solo con el número: ¿cuánto es 12 + 36?"])
    }

    /// E5b: image to `gemini-3.8-flash`. The image is the crop of one box: no question text, QR code or name.
    /// `input` says where the image came from and goes in `detail` with its size.
    static func cloudImage(_ jpeg: Data, input: String) async -> ExperimentResult {
        await runCloud(
            id: "E5b",
            parts: [
                InlineDataPart(data: jpeg, mimeType: "image/jpeg"),
                "Transcribí exactamente lo que está escrito a mano en la imagen. Respondé solo con eso.",
            ],
            input: "\(input); \(SlipRuns.describe(jpeg: jpeg))")
    }

    /// Exchange of the debug token for an App Check token. It calls no model: it tells whether
    /// the debug token is already registered before spending quota.
    static func appCheckToken() async -> ExperimentResult {
        guard isConfigured else { return notConfigured(id: "E5-appcheck") }
        let clock = ContinuousClock()
        let start = clock.now
        do {
            let token = try await AppCheck.appCheck().token(forcingRefresh: true)
            return ExperimentResult(
                id: "E5-appcheck", ok: true, ms: elapsedMs(since: start, clock),
                detail: "debug token exchanged; App Check token expires \(token.expirationDate.formatted(.iso8601)); network=\(await networkStatus())",
                output: nil)
        } catch {
            return ExperimentResult(
                id: "E5-appcheck", ok: false, ms: elapsedMs(since: start, clock),
                detail: "error=\(describe(error)); network=\(await networkStatus())", output: nil)
        }
    }

    /// The debug token to register in the Firebase console. It never leaves the device through code.
    @MainActor static func debugToken() -> String? {
        guard let app = FirebaseApp.app() else { return nil }
        return AppCheckDebugProvider(app: app)?.currentDebugToken()
    }

    // MARK: - Support

    private static func run(
        id: String, api: String, _ call: @Sendable () async throws -> GenerativeModelSession.Response<String>
    ) async -> ExperimentResult {
        guard isConfigured else { return notConfigured(id: id) }
        let network = await networkStatus()
        let clock = ContinuousClock()
        let start = clock.now
        do {
            let response = try await call()
            let version = response.rawResponse.modelVersion
            return ExperimentResult(
                id: id, ok: true, ms: elapsedMs(since: start, clock),
                detail: "modelVersion=\(version); local=\(version == systemModelVersion); api=\(api); network=\(network)",
                output: response.content)
        } catch {
            return ExperimentResult(
                id: id, ok: false, ms: elapsedMs(since: start, clock),
                detail: "error=\(describe(error)); api=\(api); network=\(network)", output: nil)
        }
    }

    private static func runCloud(id: String, parts: [any PartsRepresentable], input: String? = nil) async -> ExperimentResult {
        guard isConfigured else { return notConfigured(id: id) }
        let network = await networkStatus()
        let inputText = input.map { "; input=\($0)" } ?? ""
        let model = ai.generativeModel(modelName: cloudModel, requestOptions: RequestOptions(timeout: cloudTimeout))
        let clock = ContinuousClock()
        let start = clock.now
        do {
            let response = try await model.generateContent(parts)
            return ExperimentResult(
                id: id, ok: response.text != nil, ms: elapsedMs(since: start, clock),
                detail: "modelVersion=\(response.modelVersion); requested=\(cloudModel); api=generativeModel(modelName:).generateContent; network=\(network)\(inputText)",
                output: response.text)
        } catch {
            return ExperimentResult(
                id: id, ok: false, ms: elapsedMs(since: start, clock),
                detail: "error=\(describe(error)); requested=\(cloudModel); network=\(network)\(inputText)", output: nil)
        }
    }

    private static func notConfigured(id: String) -> ExperimentResult {
        ExperimentResult(id: id, ok: false, ms: nil, detail: "Firebase is not configured: GoogleService-Info.plist is missing from the app bundle", output: nil)
    }

    private static func elapsedMs(since start: ContinuousClock.Instant, _ clock: ContinuousClock) -> Double {
        let d = clock.now - start
        return (Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15).rounded()
    }

    /// The error as is, on one line and with a length cap: a 429 is recorded, not interpreted.
    private static func describe(_ error: any Error) -> String {
        let text = String(describing: error).replacingOccurrences(of: "\n", with: " ")
        return text.count > 600 ? String(text.prefix(600)) + "…" : text
    }

    /// Network state at the start of the call: `satisfied` (with interfaces) or `unsatisfied` (airplane mode).
    static func networkStatus() async -> String {
        await withCheckedContinuation { continuation in
            let monitor = NWPathMonitor()
            // Another update may still be queued before `cancel()` takes effect, especially right
            // after toggling airplane mode. Only the first one responds: resuming twice crashes the app.
            let answered = OSAllocatedUnfairLock(initialState: false)
            monitor.pathUpdateHandler = { path in
                let first = answered.withLock { done in
                    defer { done = true }
                    return !done
                }
                guard first else { return }
                monitor.cancel()
                var types: [String] = []
                for interface in path.availableInterfaces where !types.contains("\(interface.type)") { types.append("\(interface.type)") }
                let interfaces = types.joined(separator: "+")
                continuation.resume(returning: "\(path.status)" + (interfaces.isEmpty ? "" : "(\(interfaces))"))
            }
            monitor.start(queue: DispatchQueue(label: "app.tiza.lab.network"))
        }
    }
}
