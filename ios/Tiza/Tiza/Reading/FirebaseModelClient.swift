import FirebaseAILogic
import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "reading")

/// The adapter to the models over Firebase AI Logic (`ModelClient`), as web/src/ai/firebaseModelClient.ts, with one
/// session shape per route (plan D8, D9):
///
/// - `.cloud`, the reading's and the templates': `generativeModel(modelName:)` with the model the runner asks for, its
///   system text, `application/json` with the registry's schema and a 60 s deadline (`RequestOptions(timeout: 60)`),
///   the image first and then the text, as the Gemini guide recommends for a single image.
/// - `.onDevice`, a student's note: a new `generativeModelSession(model: .systemModel())` per call, with the task's
///   system text as the session's instructions and no other model behind it. `assetsUnavailable` (no model on this
///   iPhone) is thrown as `OnDeviceModelError.unavailable`; the 120 s deadline is runOnDevice's.
/// - `.preferOnDevice`, the class message: a new hybrid session per call, Apple's model first and the cloud model the
///   runner asks for (`textModels[0]`) behind it, with a 60 s deadline over the whole call.
///
/// The source is what really answered: on the sessions, `rawResponse.modelVersion`, which is
/// `apple-foundation-models-system-language-model` only for Apple's model. Anything else is `IN_CLOUD`, and the runner
/// refuses it on the `.onDevice` route (`route_violation`).
///
/// - Schema: 12.19.3 takes only `Schema` publicly (its JSON Schema initializer is internal), so the registry's schema
///   goes through TizaCore's `cloudSchema`, where an `enum` of integers becomes a plain integer: readView still checks
///   the numbering. A schema outside that subset fails the call. Apple's model takes a schema only as a FoundationModels
///   type (`Generable`), which the app never imports, so on the sessions the schema goes after the task's text, as the
///   SDK itself would put it in the prompt (TizaCore's `onDeviceSessionPrompt`), and the runner reads the JSON out of the
///   answer (`extractJsonObject`).
/// - Apple's model writes at most `onDeviceResponseTokenLimit` tokens per answer, on both sessions: without a limit it
///   may write until its 4,096-token window is full and only then fail (the class message did, for some 51 s), while
///   the hybrid waits for it. An answer cut at the limit is not an error for the SDK, so the hybrid does not fall back to
///   the cloud then; the runner refuses the cut answer (`bad_json`).
/// - Errors (ruling R9a): the SDK wraps a transport failure in `GenerateContentError.internalError(underlying:)`, whose
///   NSError hides it; the client throws the transport error itself, so `isNetworkFailure` sees a cut and the engine
///   probes the origin instead of spending a retry. Any other error goes as the SDK threw it.
/// - Each call leaves one line in the system log (category `reading`): its role or route, its model, who answered,
///   its outcome (ok, timeout, network or the error's domain and code) and its milliseconds. Never an image, a prompt,
///   a name or an answer.
final class FirebaseModelClient: ModelClient {
    /// The app's only `FirebaseAI`, with the Gemini Developer API. Made on the first call, after Firebase is
    /// configured.
    private static let ai = FirebaseAI.firebaseAI(backend: .googleAI())

    /// `rawResponse.modelVersion` when Apple's model answered.
    private static let systemModelVersion = "apple-foundation-models-system-language-model"

    /// A schema outside the subset of `cloudSchema`.
    struct UnsupportedSchema: Error, CustomStringConvertible {
        var description: String { "the schema is outside the subset Firebase AI Logic iOS takes" }
    }

    /// A route that needs a cloud model and came without one (the runner never sends it).
    struct MissingCloudModel: Error, CustomStringConvertible {
        var description: String { "a call on a route with the cloud came without its model" }
    }

    /// The hybrid session did not answer within its deadline (plan D9).
    struct HybridTimedOut: Error, CustomStringConvertible {
        var description: String { "the hybrid session did not answer within \(Int(cloudTimeoutMs / 1000)) s" }
    }

    func generate(_ call: ModelCall) async throws -> ModelResponse {
        switch call.route {
        case .cloud: try await cloud(call)
        case .onDevice: try await onDevice(call)
        case .preferOnDevice: try await hybrid(call)
        }
    }

    // MARK: - Routes

    private func cloud(_ call: ModelCall) async throws -> ModelResponse {
        guard let modelName = call.cloudModel else { throw MissingCloudModel() }
        let model = Self.ai.generativeModel(
            modelName: modelName, generationConfig: try jsonConfig(call.schema),
            systemInstruction: ModelContent(role: "system", parts: call.system),
            requestOptions: RequestOptions(timeout: cloudTimeoutMs / 1000))
        var parts: [any Part] = []
        if let image = call.image { parts.append(InlineDataPart(data: image, mimeType: "image/jpeg")) }
        parts.append(TextPart(call.userText))

        let role = ReadingCallContext.role?.rawValue ?? "none"
        let start = ContinuousClock.now
        do {
            let response = try await model.generateContent([ModelContent(role: "user", parts: parts)])
            record(role, modelName, answered: nil, "ok", since: start)
            return ModelResponse(text: response.text ?? "", source: .inCloud)
        } catch {
            let underlying: (any Error)? =
                if case GenerateContentError.internalError(let underlying) = error { underlying } else { nil }
            record(role, modelName, answered: nil, callOutcome(underlying ?? error), since: start)
            throw surfacedNetworkError(error, wrapped: underlying)
        }
    }

    private func onDevice(_ call: ModelCall) async throws -> ModelResponse {
        let session = Self.ai.generativeModelSession(model: .systemModel(), instructions: call.system)
        let route = ModelRoute.onDevice.rawValue
        let start = ContinuousClock.now
        do {
            let response = try await session.respond(to: sessionPrompt(call), options: Self.onDeviceOptions)
            let source = Self.source(of: response.rawResponse)
            record(route, Self.systemModelVersion, answered: source, "ok", since: start)
            return ModelResponse(text: response.content, source: source)
        } catch GenerativeModelSession.GenerationError.assetsUnavailable {
            record(route, Self.systemModelVersion, answered: nil, "unavailable", since: start)
            throw OnDeviceModelError.unavailable
        } catch {
            record(route, Self.systemModelVersion, answered: nil, callOutcome(error), since: start)
            throw error
        }
    }

    private func hybrid(_ call: ModelCall) async throws -> ModelResponse {
        guard let modelName = call.cloudModel else { throw MissingCloudModel() }
        let session = Self.ai.generativeModelSession(
            model: .hybridModel(
                primary: .systemModel(),
                secondary: .geminiModel(name: modelName, requestOptions: RequestOptions(timeout: cloudTimeoutMs / 1000))),
            instructions: call.system)
        // The cloud side is bound by the schema; Apple's model reads it in the prompt, and its answer is limited.
        let prompt = sessionPrompt(call)
        let options = ResponseGenerationOptions.hybrid(gemini: try jsonConfig(call.schema), foundationModels: Self.onDeviceOptions)
        let route = ModelRoute.preferOnDevice.rawValue
        let start = ContinuousClock.now
        do {
            let response = try await Self.withDeadline(ms: cloudTimeoutMs) {
                let response = try await session.respond(to: prompt, options: options)
                return ModelResponse(text: response.content, source: Self.source(of: response.rawResponse))
            }
            record(route, modelName, answered: response.source, "ok", since: start)
            return response
        } catch {
            record(route, modelName, answered: nil, error is HybridTimedOut ? "timeout" : callOutcome(error), since: start)
            throw error
        }
    }

    // MARK: - Helpers

    /// `application/json` with the registry's schema as the SDK's `Schema`.
    private func jsonConfig(_ schema: TizaCore.JSONValue) throws -> GenerationConfig {
        guard let schema = cloudSchema(schema) else { throw UnsupportedSchema() }
        return GenerationConfig(responseMIMEType: "application/json", responseSchema: firebaseSchema(schema))
    }

    /// The text of a session call: the task's text and then its schema (TizaCore's `onDeviceSessionPrompt`, which the
    /// tests measure against Apple's window).
    private func sessionPrompt(_ call: ModelCall) -> String {
        onDeviceSessionPrompt(userText: call.userText, schema: call.schema)
    }

    /// Apple's side of a session: an answer of at most `onDeviceResponseTokenLimit` tokens.
    private static let onDeviceOptions = FirebaseAI.GenerationOptions(maximumResponseTokens: onDeviceResponseTokenLimit)

    private static func source(of response: GenerateContentResponse) -> InferenceSource {
        response.modelVersion == systemModelVersion ? .onDevice : .inCloud
    }

    /// `operation`'s result, or `HybridTimedOut` once `ms` pass, whichever comes first. As the runner's deadline, the
    /// call and a timer race as two unstructured tasks into a one-element stream, so a session that ignores
    /// cancellation cannot hold the caller; past the deadline its task is cancelled and whatever it returns is dropped.
    private static func withDeadline<T: Sendable>(
        ms: Double, _ operation: @escaping @Sendable () async throws -> T
    ) async throws -> T {
        let (outcomes, sink) = AsyncStream.makeStream(of: Result<T, any Error>.self, bufferingPolicy: .bufferingOldest(1))
        let worker = Task {
            do {
                sink.yield(.success(try await operation()))
            } catch {
                sink.yield(.failure(error))
            }
        }
        let timer = Task {
            do {
                try await Task.sleep(for: .milliseconds(ms))
            } catch {
                return  // cancelled: the call answered first
            }
            sink.yield(.failure(HybridTimedOut()))
        }
        var first: Result<T, any Error> = .failure(CancellationError())
        for await outcome in outcomes {
            first = outcome
            break
        }
        sink.finish()
        worker.cancel()
        timer.cancel()
        return try first.get()
    }

    private func record(
        _ label: String, _ model: String, answered: InferenceSource?, _ outcome: String,
        since start: ContinuousClock.Instant
    ) {
        let (seconds, attoseconds) = start.duration(to: .now).components
        let ms = Int((Double(seconds) * 1000 + Double(attoseconds) / 1e15).rounded())
        let by = answered?.rawValue ?? "-"
        log.notice(
            "call role=\(label, privacy: .public) model=\(model, privacy: .public) answered=\(by, privacy: .public) outcome=\(outcome, privacy: .public) ms=\(ms, privacy: .public)"
        )
    }
}

/// TizaCore's CloudSchema as the SDK's `Schema`, one to one. An object's properties keep their order as the API's
/// `propertyOrdering`, and the names `required` leaves out are optional.
private func firebaseSchema(_ schema: CloudSchema) -> Schema {
    switch schema {
    case .string: .string()
    case .enumeration(let values): .enumeration(values: values)
    case .integer: .integer()
    case .number: .double()
    case .boolean: .boolean()
    case .array(let item): .array(items: firebaseSchema(item))
    case .object(let properties, let optional):
        .object(
            properties: Dictionary(
                properties.map { ($0.name, firebaseSchema($0.schema)) }, uniquingKeysWith: { first, _ in first }),
            optionalProperties: optional, propertyOrdering: properties.map(\.name))
    }
}
