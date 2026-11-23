import FirebaseAILogic
import FirebaseAppCheck
import FirebaseCore
import Foundation
import Network
import os

// Toda llamada a un modelo pasa por Firebase AI Logic. Este archivo no importa FoundationModels:
// el modelo del sistema se nombra solo con los tipos del SDK de Firebase.

enum ModelExperiments {
    /// El modelo que midieron E1 y E5. No es el par del producto: desde el 21 nov, la receta en la nube lee con
    /// `gemini-3.1-flash-lite` la vista de casilleros (lectura 1) y con `gemini-3.5-flash-lite` la vista invertida
    /// (lectura 2), spec §6.4. Los nombres salen de Remote Config (`cloud_reader1_models`, `cloud_reader2_models`).
    static let cloudModel = "gemini-3.8-flash"
    /// El secundario cuando E3 tiene que correr por la sesión híbrida.
    static let cloudLiteModel = "gemini-3.5-flash-lite"
    /// Valor de `rawResponse.modelVersion` cuando respondió el modelo del sistema.
    static let systemModelVersion = "apple-foundation-models-system-language-model"
    /// Mismo tope que la web para una llamada a la nube.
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

    /// Sesión con un único modelo, el del sistema: sin secundario, el SDK no tiene a dónde caer.
    private static func localOnlySession() -> GenerativeModelSession {
        ai.generativeModelSession(model: .systemModel())
    }

    private static let localOnlyAPI = "FirebaseAI.generativeModelSession(model: .systemModel())"

    // MARK: - Experimentos

    /// E1: sesión híbrida, modelo del sistema primero y `gemini-3.8-flash` como secundario.
    static func hybridText(prompt: String) async -> ExperimentResult {
        await run(id: "E1", api: "generativeModelSession(model: .hybridModel(primary: .systemModel(), secondary: .geminiModel(name: \"\(cloudModel)\")))") {
            try await hybridSession(secondary: cloudModel).respond(to: prompt)
        }
    }

    /// E2: sesión solo con el modelo del sistema. `ok` solo si la API existe y responde local.
    static func localOnlySession(prompt: String) async -> ExperimentResult {
        let r = await run(id: "E2", api: localOnlyAPI) { try await localOnlySession().respond(to: prompt) }
        // Sin secundario no debería poder responder otro modelo; si pasara, E2 no vale.
        let local = r.detail.contains("modelVersion=\(systemModelVersion);")
        return ExperimentResult(id: r.id, ok: r.ok && local, ms: r.ms, detail: r.detail, output: r.output)
    }

    /// E3: `runs` corridas de la nota, cada una en una sesión nueva. Usa la sesión local de E2; si esa
    /// sesión no responde, sigue por la híbrida con `gemini-3.5-flash-lite` de secundario y lo anota.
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
                    detail: r.detail + " La sesión local de E2 falló y E3 corre por la híbrida: [\(localFailure)]",
                    output: r.output)
            }
            results.append(r)
        }
        return results
    }

    /// E5a: texto a `gemini-3.8-flash`, con App Check aplicado.
    static func cloudText() async -> ExperimentResult {
        await runCloud(id: "E5a", parts: ["Respondé solo con el número: ¿cuánto es 12 + 36?"])
    }

    /// E5b: imagen a `gemini-3.8-flash`. La imagen es el recorte de un casillero: sin enunciado, QR ni nombre.
    /// `input` dice de dónde salió la imagen y queda en `detail` con su tamaño.
    static func cloudImage(_ jpeg: Data, input: String) async -> ExperimentResult {
        await runCloud(
            id: "E5b",
            parts: [
                InlineDataPart(data: jpeg, mimeType: "image/jpeg"),
                "Transcribí exactamente lo que está escrito a mano en la imagen. Respondé solo con eso.",
            ],
            input: "\(input); \(SlipRuns.describe(jpeg: jpeg))")
    }

    /// Canje del debug token por un token de App Check. No llama a ningún modelo: sirve para saber si
    /// el debug token ya está registrado antes de gastar cuota.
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

    /// El debug token que hay que registrar en la consola de Firebase. No sale del dispositivo por código.
    @MainActor static func debugToken() -> String? {
        guard let app = FirebaseApp.app() else { return nil }
        return AppCheckDebugProvider(app: app)?.currentDebugToken()
    }

    // MARK: - Apoyo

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

    /// El error tal cual, en una línea y con tope de largo: un 429 se registra, no se interpreta.
    private static func describe(_ error: any Error) -> String {
        let text = String(describing: error).replacingOccurrences(of: "\n", with: " ")
        return text.count > 600 ? String(text.prefix(600)) + "…" : text
    }

    /// Estado de la red al empezar la llamada: `satisfied` (con interfaces) o `unsatisfied` (modo avión).
    static func networkStatus() async -> String {
        await withCheckedContinuation { continuation in
            let monitor = NWPathMonitor()
            // Puede quedar encolada otra actualización antes de que `cancel()` surta efecto, sobre todo justo
            // después de cambiar el modo avión. Solo la primera responde: reanudar dos veces cierra la app.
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
