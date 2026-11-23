import Foundation

// Port of web/src/ai/runTask.ts: the only way out to a model. One entry per route, each taking only the tasks of its
// route by type (CloudTask, OnDeviceTask, PreferOnDeviceTask); the route is checked again at run time. No entry throws:
// every failure comes back as a TaskError.

public struct ModelCall: Sendable {
    public var route: ModelRoute
    public var system: String
    public var userText: String
    public var image: Data?
    public var schema: JSONValue
    public var inputLanguages: [String]
    /// The cloud model asked for; nil on the `onDevice` route.
    public var cloudModel: String?

    public init(
        route: ModelRoute, system: String, userText: String, image: Data? = nil, schema: JSONValue,
        inputLanguages: [String], cloudModel: String? = nil
    ) {
        self.route = route
        self.system = system
        self.userText = userText
        self.image = image
        self.schema = schema
        self.inputLanguages = inputLanguages
        self.cloudModel = cloudModel
    }
}

public struct ModelResponse: Sendable {
    public var text: String
    /// Who really answered: the runner refuses a source that is not the route's.
    public var source: InferenceSource

    public init(text: String, source: InferenceSource) {
        self.text = text
        self.source = source
    }
}

/// The adapter to the models: the app's, over Firebase AI Logic. It answers by the route of the call and says which
/// source answered.
public protocol ModelClient: Sendable {
    func generate(_ call: ModelCall) async throws -> ModelResponse
}

public enum TaskFailure: String, Sendable {
    case routeNotAllowed = "route_not_allowed", missingCloudModel = "missing_cloud_model"
    case routeViolation = "route_violation", badJson = "bad_json", modelError = "model_error"
    case privacyViolation = "privacy_violation"
}

public struct TaskSuccess<O: Sendable>: Sendable {
    public var output: O
    public var source: InferenceSource
    /// The cloud model asked for if the cloud answered; `onDeviceModel` if the device did.
    public var model: String
    public var ms: Double

    public init(output: O, source: InferenceSource, model: String, ms: Double) {
        self.output = output
        self.source = source
        self.model = model
        self.ms = ms
    }
}

public struct TaskError: Error, Sendable {
    public var failure: TaskFailure
    /// What went wrong, to log. It never quotes an individual task's answer nor the client's message for it, and it
    /// names an input field, never its text: no student name ever goes in a detail.
    public var detail: String
    public var ms: Double
    /// What the client threw (a `model_error`), or `OnDeviceModelError.timedOut` when runOnDevice's deadline passed.
    public var underlying: (any Error)?
    /// Which rule a `bad_json` answer broke, by name, to log (never the answer): `fence_not_closed`, `no_json_object`,
    /// `text_around_object` or `malformed_json` when it is not a JSON object alone (noJsonObjectRule); otherwise the
    /// task's own rule (`TizaTask.rejection`, such as `bracketed`), or `schema_shape`. nil for any other failure.
    public var rule: String?

    public init(failure: TaskFailure, detail: String, ms: Double, underlying: (any Error)? = nil, rule: String? = nil) {
        self.failure = failure
        self.detail = detail
        self.ms = ms
        self.underlying = underlying
        self.rule = rule
    }
}

/// `unavailable`: the app's client throws it when the device has no model (`assetsUnavailable`). `timedOut`:
/// runOnDevice's deadline passed.
public enum OnDeviceModelError: Error, Equatable, Sendable {
    case unavailable, timedOut
}

/// A cloud call, with its model (blank: `missing_cloud_model`, and no call). If a text of the input contains one of
/// `forbiddenTexts` (`forbiddenMatcher`), the call does not go out: `privacy_violation`, naming the field. The answer
/// is schema-bound JSON, parsed strictly.
public func runCloud<T: CloudTask>(
    _ task: T.Type, _ client: any ModelClient, _ input: T.Input, model: String, image: Data? = nil,
    forbiddenTexts: [String] = []
) async -> Result<TaskSuccess<T.Output>, TaskError> {
    await run(
        task, client, input, route: .cloud, cloudModel: model, image: image, forbiddenTexts: forbiddenTexts,
        timeoutMs: nil)
}

/// A call to the device's model, with a deadline: past `timeoutMs`, a `model_error` with `underlying`
/// `OnDeviceModelError.timedOut`, without waiting for the client. The answer may come in a Markdown fence
/// (`extractJsonObject`).
public func runOnDevice<T: OnDeviceTask>(
    _ task: T.Type, _ client: any ModelClient, _ input: T.Input, timeoutMs: Double = onDeviceTimeoutMs
) async -> Result<TaskSuccess<T.Output>, TaskError> {
    await run(
        task, client, input, route: .onDevice, cloudModel: nil, image: nil, forbiddenTexts: [], timeoutMs: timeoutMs)
}

/// The device's model if it is available and, if not, the cloud model asked for (spec §6.7). Either source is taken,
/// and the result says which one answered. Since the call may reach the cloud, `forbiddenTexts` applies as in the
/// cloud. The deadline is the client's (plan D9).
public func runPreferOnDevice<T: PreferOnDeviceTask>(
    _ task: T.Type, _ client: any ModelClient, _ input: T.Input, cloudModel: String, forbiddenTexts: [String]
) async -> Result<TaskSuccess<T.Output>, TaskError> {
    await run(
        task, client, input, route: .preferOnDevice, cloudModel: cloudModel, image: nil,
        forbiddenTexts: forbiddenTexts, timeoutMs: nil)
}

/// The sources each route takes.
private func acceptedSources(_ route: ModelRoute) -> [InferenceSource] {
    switch route {
    case .onDevice: [.onDevice]
    case .cloud: [.inCloud]
    case .preferOnDevice: [.onDevice, .inCloud]
    }
}

private func run<T: TizaTask>(
    _ task: T.Type, _ client: any ModelClient, _ input: T.Input, route: ModelRoute, cloudModel: String?,
    image: Data?, forbiddenTexts: [String], timeoutMs: Double?
) async -> Result<TaskSuccess<T.Output>, TaskError> {
    do {
        try assertRouteAllowed(privacy: T.privacy, allowedRoutes: T.allowedRoutes, route: route)
    } catch {
        return .failure(TaskError(failure: .routeNotAllowed, detail: String(describing: error), ms: 0))
    }
    if route != .onDevice {
        guard let cloudModel, !jsTrimmed(cloudModel).isEmpty else {
            let given = cloudModel.map(jsonStringLiteral) ?? "absent"
            let detail = "route \(route.rawValue) without a model (\(given))"
            return .failure(TaskError(failure: .missingCloudModel, detail: detail, ms: 0))
        }
        // Only the texts of the input, never the instructions.
        if let field = forbiddenField(input, forbiddenTexts) {
            return .failure(TaskError(failure: .privacyViolation, detail: "forbidden text in \(field)", ms: 0))
        }
    }
    let call = ModelCall(
        route: route, system: T.system, userText: T.userText(input), image: image, schema: T.schema(input),
        inputLanguages: T.inputLanguages(input), cloudModel: route == .onDevice ? nil : cloudModel)

    // An individual task's answer, and the client's message about it, may carry the student's name: the detail,
    // which is logged, quotes neither.
    let individual = T.privacy == .individual
    let start = ContinuousClock.now
    let outcome = await generate(client, call, timeoutMs: timeoutMs)
    let ms = milliseconds(start.duration(to: .now))

    let response: ModelResponse
    switch outcome {
    case .answered(let answer):
        response = answer
    case .failed(let error):
        let detail = describe(error, quoting: !individual)
        return .failure(TaskError(failure: .modelError, detail: detail, ms: ms, underlying: error))
    case .timedOut(let afterMs):
        return .failure(
            TaskError(
                failure: .modelError, detail: "on-device call timed out after \(seconds(afterMs)) s", ms: ms,
                underlying: OnDeviceModelError.timedOut))
    }

    let accepted = acceptedSources(route)
    guard accepted.contains(response.source) else {
        let expected = accepted.map(\.rawValue).joined(separator: " or ")
        return .failure(
            TaskError(
                failure: .routeViolation,
                detail: "route \(route.rawValue): expected the source \(expected) and got \(response.source.rawValue)",
                ms: ms))
    }

    let raw = individual ? "(answer omitted: individual task)" : jsonStringLiteral(String(response.text.prefix(200)))
    // The cloud is bound by the schema; the device's session may wrap its JSON in a Markdown fence.
    let object = route == .cloud ? strictJsonObject(response.text) : extractJsonObject(response.text)
    guard let object else {
        let rule = noJsonObjectRule(response.text, fenced: route != .cloud)
        return .failure(TaskError(failure: .badJson, detail: "not a JSON object (\(rule)): \(raw)", ms: ms, rule: rule))
    }
    guard let output = T.parseOutput(object) else {
        let rule = T.rejection(object) ?? "schema_shape"
        let detail = "the shape is not that of the schema of \(T.id.rawValue) (\(rule)): \(raw)"
        return .failure(TaskError(failure: .badJson, detail: detail, ms: ms, rule: rule))
    }
    // The source is one of the route's: if the cloud answered, the model is the cloud model asked for.
    let model = if response.source == .inCloud, let cloudModel { cloudModel } else { onDeviceModel }
    return .success(TaskSuccess(output: output, source: response.source, model: model, ms: ms))
}

private enum CallOutcome: Sendable {
    case answered(ModelResponse)
    case failed(any Error)
    case timedOut(afterMs: Double)
}

/// The client's answer, or, with a finite `timeoutMs`, whichever comes first of the answer and the deadline.
///
/// The runner never awaits the call itself, so a client that never returns and ignores cancellation cannot hold it:
/// the call and a timer run as two unstructured tasks that race to yield into a one-element stream, and the runner
/// waits only for the stream's first element. (A task group would not do: it waits for all its children before it
/// returns.) When the deadline wins, the call is abandoned: its task is cancelled, which a client may ignore, and it
/// keeps running, holding the call and its texts, until the client returns; whatever it returns then is dropped,
/// because the stream is already finished. If the caller is cancelled while waiting, the stream ends at once and the
/// outcome is a `CancellationError`.
private func generate(_ client: any ModelClient, _ call: ModelCall, timeoutMs: Double?) async -> CallOutcome {
    guard let timeoutMs, timeoutMs.isFinite else {
        do {
            return .answered(try await client.generate(call))
        } catch {
            return .failed(error)
        }
    }
    let (outcomes, sink) = AsyncStream.makeStream(of: CallOutcome.self, bufferingPolicy: .bufferingOldest(1))
    let worker = Task {
        do {
            sink.yield(.answered(try await client.generate(call)))
        } catch {
            sink.yield(.failed(error))
        }
    }
    let timer = Task {
        do {
            try await Task.sleep(for: .milliseconds(max(0, timeoutMs)))
        } catch {
            return  // cancelled: the call answered first
        }
        sink.yield(.timedOut(afterMs: timeoutMs))
    }
    var first: CallOutcome = .failed(CancellationError())
    for await outcome in outcomes {
        first = outcome
        break
    }
    sink.finish()
    worker.cancel()
    timer.cancel()
    return first
}

/// The client's error for a detail. For an individual task only its type: its message may quote the prompt, which
/// carries the student's name. An `OnDeviceModelError` has no text of its own, so it is always given.
private func describe(_ error: any Error, quoting: Bool) -> String {
    if let error = error as? OnDeviceModelError { return "on-device model error: \(error)" }
    return quoting ? String(describing: error) : "\(type(of: error)) (message omitted: individual task)"
}

private func milliseconds(_ duration: Duration) -> Double {
    let (seconds, attoseconds) = duration.components
    return Double(seconds) * 1000 + Double(attoseconds) / 1e15
}

/// Milliseconds as seconds, printed as JavaScript prints a number: 120000 is "120", 50 is "0.05".
private func seconds(_ ms: Double) -> String {
    let value = ms / 1000
    return value == value.rounded() && abs(value) < 1e15 ? String(Int(value)) : String(value)
}
