import FirebaseAILogic
import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "reading")

/// The adapter to the models over Firebase AI Logic (`ModelClient`), as web/src/ai/firebaseModelClient.ts. In this
/// task only the `.cloud` route, the reading's: `generativeModel(modelName:)` with the model the runner asks for, its
/// system text, `application/json` with the registry's schema and a 60 s deadline (`RequestOptions(timeout: 60)`), the
/// image first and then the text, as the Gemini guide recommends for a single image. Any other route throws without
/// calling a model.
///
/// - Schema: 12.19.3 takes only `Schema` publicly (its JSON Schema initializer is internal), so the registry's schema
///   goes through TizaCore's `cloudSchema`, where an `enum` of integers becomes a plain integer: readView still checks
///   the numbering. A schema outside that subset fails the call.
/// - Errors (ruling R9a): the SDK wraps a transport failure in `GenerateContentError.internalError(underlying:)`, whose
///   NSError hides it; the client throws the transport error itself, so `isNetworkFailure` sees a cut and the engine
///   probes the origin instead of spending a retry. Any other error goes as the SDK threw it.
/// - Each call leaves one line in the system log (category `reading`): its role, its model, its outcome (ok, timeout,
///   network or the error's domain and code) and its milliseconds. Never an image, a prompt or an answer.
final class FirebaseModelClient: ModelClient {
    /// The app's only `FirebaseAI`, with the Gemini Developer API. Made on the first call, after Firebase is
    /// configured.
    private static let ai = FirebaseAI.firebaseAI(backend: .googleAI())

    /// A call on a route this client does not take yet.
    struct UnsupportedRoute: Error, CustomStringConvertible {
        let route: ModelRoute
        var description: String { "the iOS client takes only the cloud route, not \(route.rawValue)" }
    }

    /// A schema outside the subset of `cloudSchema`.
    struct UnsupportedSchema: Error, CustomStringConvertible {
        var description: String { "the schema is outside the subset Firebase AI Logic iOS takes" }
    }

    func generate(_ call: ModelCall) async throws -> ModelResponse {
        guard call.route == .cloud, let modelName = call.cloudModel else { throw UnsupportedRoute(route: call.route) }
        guard let schema = cloudSchema(call.schema) else { throw UnsupportedSchema() }
        let model = Self.ai.generativeModel(
            modelName: modelName,
            generationConfig: GenerationConfig(responseMIMEType: "application/json", responseSchema: firebaseSchema(schema)),
            systemInstruction: ModelContent(role: "system", parts: call.system),
            requestOptions: RequestOptions(timeout: cloudTimeoutMs / 1000))
        var parts: [any Part] = []
        if let image = call.image { parts.append(InlineDataPart(data: image, mimeType: "image/jpeg")) }
        parts.append(TextPart(call.userText))

        let role = ReadingCallContext.role?.rawValue ?? "none"
        let start = ContinuousClock.now
        do {
            let response = try await model.generateContent([ModelContent(role: "user", parts: parts)])
            record(role, modelName, "ok", since: start)
            return ModelResponse(text: response.text ?? "", source: .inCloud)
        } catch {
            let underlying: (any Error)? =
                if case GenerateContentError.internalError(let underlying) = error { underlying } else { nil }
            record(role, modelName, callOutcome(underlying ?? error), since: start)
            throw surfacedNetworkError(error, wrapped: underlying)
        }
    }

    private func record(_ role: String, _ model: String, _ outcome: String, since start: ContinuousClock.Instant) {
        let (seconds, attoseconds) = start.duration(to: .now).components
        let ms = Int((Double(seconds) * 1000 + Double(attoseconds) / 1e15).rounded())
        log.notice(
            "call role=\(role, privacy: .public) model=\(model, privacy: .public) outcome=\(outcome, privacy: .public) ms=\(ms, privacy: .public)"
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
