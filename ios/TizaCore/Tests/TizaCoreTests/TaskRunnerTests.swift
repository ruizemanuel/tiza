import Foundation
import Testing
@testable import TizaCore

// The task runner against fake ModelClients, as web/test/runTask.test.ts does against the web's: the route is checked
// at run time, no name leaves for the cloud, an answer from a source that is not the route's is refused, and an
// individual task's answer is never quoted in a detail.

private struct Boom: Error {
    let message: String
}

/// Answers every call with `respond`, and keeps the calls it got.
private actor FakeClient: ModelClient {
    private(set) var calls: [ModelCall] = []
    private let respond: @Sendable (ModelCall) throws -> ModelResponse

    init(_ respond: @escaping @Sendable (ModelCall) throws -> ModelResponse) {
        self.respond = respond
    }

    init(text: String, source: InferenceSource) {
        self.init { _ in ModelResponse(text: text, source: source) }
    }

    func generate(_ call: ModelCall) async throws -> ModelResponse {
        calls.append(call)
        return try respond(call)
    }
}

/// Never answers and ignores cancellation: it parks every call until `release`.
private actor HangingClient: ModelClient {
    private(set) var calls = 0
    private var parked: [CheckedContinuation<ModelResponse, any Error>] = []
    /// The calls that have not ended yet.
    var pending: Int { parked.count }

    func generate(_ call: ModelCall) async throws -> ModelResponse {
        calls += 1
        return try await withCheckedThrowingContinuation { parked.append($0) }
    }

    /// Lets the parked calls end, long after the runner gave up on them.
    func release() {
        for call in parked { call.resume(throwing: Boom(message: "released")) }
        parked = []
    }
}

/// An individual task that claims the cloud route: what the types stop, the runner stops at run time.
private enum SneakyIndividualTask: CloudTask {
    static let id = TaskId.studentNote
    static let privacy = PrivacyClass.individual
    static let allowedRoutes: [ModelRoute] = [.cloud]
    static let system = StudentNoteTask.system
    static func userText(_ input: StudentNoteInput) -> String { StudentNoteTask.userText(input) }
    static func schema(_ input: StudentNoteInput) -> JSONValue { StudentNoteTask.schema(input) }
    static func inputLanguages(_ input: StudentNoteInput) -> [String] { StudentNoteTask.inputLanguages(input) }
    static func parseOutput(_ json: [String: JSONValue]) -> TextOutput? { StudentNoteTask.parseOutput(json) }
}

private let note = StudentNoteInput(
    language: .en, studentName: "Ava M.",
    facts: NoteFacts(correct: 3, total: 5, shown: [], repeated: [], overcome: []))
private let template = NoteTemplateInput(language: .es, groupKind: .ready, misconception: nil, total: 5)
private let message = ClassMessageInput(
    language: .es, topic: "fracciones", submitted: 3, total: 4,
    groups: [ClassMessageGroup(label: "Listos para avanzar", size: 2, mistake: false)])
private let roster = ["Ava M.", "Sofía"]
private let cloudModel = "gemini-3.5-flash-lite"

private extension Result {
    var value: Success? {
        if case .success(let value) = self { value } else { nil }
    }
    var error: Failure? {
        if case .failure(let error) = self { error } else { nil }
    }
}

@Suite struct TaskRunnerTests {
    @Test func cloudWithoutModelIsMissingCloudModel() async throws {
        let client = FakeClient(text: #"{"text":"{name} avanzó."}"#, source: .inCloud)
        for model in ["", "   ", "\u{3000}\u{FEFF}"] {
            let error = try #require(
                await runCloud(NoteTemplateTask.self, client, template, model: model).error, "\(escapedScalars(model))")
            #expect(error.failure == .missingCloudModel)
            #expect(error.ms == 0)
        }
        let error = try #require(
            await runPreferOnDevice(ClassMessageTask.self, client, message, cloudModel: "", forbiddenTexts: []).error)
        #expect(error.failure == .missingCloudModel)
        #expect(await client.calls.isEmpty)
    }

    @Test func nameInTopicIsPrivacyViolationAndNoCall() async throws {
        let client = FakeClient(text: #"{"text":"Familias:"}"#, source: .onDevice)
        var named = message
        named.topic = "Repaso de Sofía"
        let error = try #require(
            await runPreferOnDevice(
                ClassMessageTask.self, client, named, cloudModel: cloudModel, forbiddenTexts: roster
            ).error)
        #expect(error.failure == .privacyViolation)
        #expect(error.detail == "forbidden text in input.topic")
        #expect(error.ms == 0)

        // Nested texts are searched too, and the detail names the field, never the text.
        var labelled = message
        labelled.groups.append(ClassMessageGroup(label: "Ava M. y amigos", size: 1, mistake: true))
        let label = try #require(
            await runPreferOnDevice(
                ClassMessageTask.self, client, labelled, cloudModel: cloudModel, forbiddenTexts: roster
            ).error)
        #expect(label.detail == "forbidden text in input.groups[1].label")
        let mistake = NoteTemplateInput(
            language: .es, groupKind: .misconception,
            misconception: MisconceptionText(name: "Error de Sofía", explanation: "e", hint: "h"), total: 5)
        let named2 = try #require(
            await runCloud(NoteTemplateTask.self, client, mistake, model: cloudModel, forbiddenTexts: roster).error)
        #expect(named2.detail == "forbidden text in input.misconception.name")
        // A box type is a text of the input on the web, too.
        let boxes = ReadBoxesViewInput(boxes: [(n: 1, type: .integer), (n: 2, type: .word)], language: .es)
        let typed = try #require(
            await runCloud(ReadBoxesViewTask.self, client, boxes, model: cloudModel, forbiddenTexts: ["Word"]).error)
        #expect(typed.detail == "forbidden text in input.boxes[1].type")
        for detail in [error.detail, label.detail, named2.detail, typed.detail] {
            #expect(!detail.contains("Sof") && !detail.contains("Ava") && !detail.contains("Word"), "\(detail)")
        }
        #expect(await client.calls.isEmpty)

        // The instructions are never searched: "help" and "Write" are in them, not in the input.
        let ok = await runPreferOnDevice(
            ClassMessageTask.self, client, message, cloudModel: cloudModel, forbiddenTexts: ["help", "Write"])
        #expect(ok.value?.output == TextOutput(text: "Familias:"))
        #expect(await client.calls.count == 1)
    }

    @Test func onDeviceAnswerFromCloudIsRouteViolation() async throws {
        let cloud = FakeClient(text: #"{"text":"Ava M. answered 3 of 5 questions correctly."}"#, source: .inCloud)
        let error = try #require(await runOnDevice(StudentNoteTask.self, cloud, note).error)
        #expect(error.failure == .routeViolation)
        #expect(!error.detail.contains("Ava"))

        // The other way round, and the sources no model answers from.
        let device = FakeClient(text: #"{"text":"{name} avanzó."}"#, source: .onDevice)
        let fromDevice = await runCloud(NoteTemplateTask.self, device, template, model: cloudModel)
        #expect(fromDevice.error?.failure == .routeViolation)
        for source in [InferenceSource.teacher, .recorded] {
            let other = FakeClient(text: #"{"text":"Familias:"}"#, source: source)
            let result = await runPreferOnDevice(
                ClassMessageTask.self, other, message, cloudModel: cloudModel, forbiddenTexts: [])
            #expect(result.error?.failure == .routeViolation, "\(source)")
        }
    }

    @Test func preferOnDeviceTakesEitherSourceAndSaysWhichAnswered() async throws {
        let device = FakeClient(text: #"{"text":"Familias:"}"#, source: .onDevice)
        let local = try #require(
            await runPreferOnDevice(
                ClassMessageTask.self, device, message, cloudModel: cloudModel, forbiddenTexts: roster
            ).value)
        #expect(local.source == .onDevice)
        #expect(local.model == onDeviceModel)
        let call = try #require(await device.calls.first)
        #expect(call.route == .preferOnDevice)
        #expect(call.cloudModel == cloudModel)

        let cloud = FakeClient(text: #"{"text":"Familias:"}"#, source: .inCloud)
        let remote = try #require(
            await runPreferOnDevice(
                ClassMessageTask.self, cloud, message, cloudModel: cloudModel, forbiddenTexts: roster
            ).value)
        #expect(remote.source == .inCloud)
        #expect(remote.model == cloudModel)
    }

    @Test func noteFailureDetailNeverQuotesTheAnswer() async throws {
        let answers = [
            "Ava M. answered 3 of 5 questions correctly.",
            #"{"text":"Ava M. did well. [Teacher's Name]"}"#,
            #"["Ava M."]"#,
            #"{"text":"Ava M."#,
        ]
        for answer in answers {
            let client = FakeClient(text: answer, source: .onDevice)
            let error = try #require(await runOnDevice(StudentNoteTask.self, client, note).error, "\(answer)")
            #expect(error.failure == .badJson, "\(answer)")
            #expect(!error.detail.contains("Ava"), "\(error.detail)")
        }

        // Nor the client's error, whose message may quote the prompt.
        let failing = FakeClient { _ in throw Boom(message: "no answer for Ava M.") }
        let error = try #require(await runOnDevice(StudentNoteTask.self, failing, note).error)
        #expect(error.failure == .modelError)
        #expect(!error.detail.contains("Ava"), "\(error.detail)")
        #expect((error.underlying as? Boom)?.message == "no answer for Ava M.")

        // An anonymous task's bad answer is quoted, as on the web.
        let anonymous = FakeClient(text: "not json at all", source: .inCloud)
        let quoted = try #require(await runCloud(NoteTemplateTask.self, anonymous, template, model: cloudModel).error)
        #expect(quoted.failure == .badJson)
        #expect(quoted.detail.contains("not json at all"))
    }

    @Test func fencedJsonOnDeviceParses() async throws {
        let text = "Ava M. answered 3 of 5 questions correctly."
        let client = FakeClient(text: "  ```json\n{\"text\": \"\(text)\"}\n```\n", source: .onDevice)
        let success = try #require(await runOnDevice(StudentNoteTask.self, client, note).value)
        #expect(success.output == TextOutput(text: text))
        #expect(success.source == .onDevice)
        #expect(success.model == onDeviceModel)
        #expect(success.ms >= 0)

        let call = try #require(await client.calls.first)
        #expect(call.route == .onDevice)
        #expect(call.cloudModel == nil)
        #expect(call.image == nil)
        #expect(call.system == StudentNoteTask.system)
        #expect(call.userText == StudentNoteTask.userText(note))
        #expect(call.userText.contains("Student: Ava M."))
        #expect(call.schema == StudentNoteTask.schema(note))
        #expect(call.inputLanguages == ["en"])

        // extractJsonObject takes off spaces and one fence around the object, nothing else.
        let object: [String: JSONValue] = ["a": .number(1)]
        #expect(extractJsonObject(#" {"a":1} "#) == object)
        #expect(extractJsonObject("```\n{\"a\":1}\n```") == object)
        #expect(extractJsonObject("```JSON {\"a\":1}```") == object)
        #expect(extractJsonObject("```json\n{\"a\":1}") == nil)
        #expect(extractJsonObject("Here it is: {\"a\":1}") == nil)
        #expect(extractJsonObject("[1]") == nil)
        #expect(extractJsonObject("") == nil)
        #expect(extractJsonObject(#"{"t":true,"n":1.5,"z":null,"l":[0,"x"]}"#)
            == ["t": .bool(true), "n": .number(1.5), "z": .null, "l": .array([.number(0), .string("x")])])
    }

    @Test func badJsonFromCloudIsBadJson() async throws {
        // The cloud answers with schema-bound JSON: a fence is not taken off there.
        let answers = [
            "```json\n{\"text\":\"{name} avanzó.\"}\n```", "not json", "[1]", #""{name} avanzó.""#, #"{"text":3}"#,
        ]
        for answer in answers {
            let client = FakeClient(text: answer, source: .inCloud)
            let result = await runCloud(NoteTemplateTask.self, client, template, model: cloudModel)
            #expect(result.error?.failure == .badJson, "\(answer)")
        }
        let client = FakeClient(text: #"{"text":"{name} avanzó."}"#, source: .inCloud)
        let success = try #require(await runCloud(NoteTemplateTask.self, client, template, model: cloudModel).value)
        #expect(success.output == TextOutput(text: "{name} avanzó."))
        #expect(success.source == .inCloud)
        #expect(success.model == cloudModel)
        let call = try #require(await client.calls.first)
        #expect(call.route == .cloud)
        #expect(call.cloudModel == cloudModel)
        #expect(call.inputLanguages == ["en", "es"])
    }

    @Test func clientErrorIsModelErrorWithUnderlying() async throws {
        let unavailable = FakeClient { _ in throw OnDeviceModelError.unavailable }
        let local = try #require(await runOnDevice(StudentNoteTask.self, unavailable, note).error)
        #expect(local.failure == .modelError)
        #expect(local.underlying as? OnDeviceModelError == .unavailable)

        let quota = FakeClient { _ in throw Boom(message: "quota exceeded") }
        let remote = try #require(await runCloud(NoteTemplateTask.self, quota, template, model: cloudModel).error)
        #expect(remote.failure == .modelError)
        #expect((remote.underlying as? Boom)?.message == "quota exceeded")
        #expect(remote.detail.contains("quota exceeded"))
    }

    // The client still holds the call when the runner comes back: the runner never waited for it. A runner that did
    // would hang here for good, since the client ignores cancellation (a time limit would not end the test either), so
    // a backstop releases the call after 90 s and the expectations below fail instead. There is no tight bound on the
    // wall clock: the full `swift test` runs synchronous imaging tests that hold every thread of the cooperative pool
    // for 20 to 30 s, and no timer of Swift concurrency fires on time then. Alone, this test takes some 60 ms.
    @Test func hungOnDeviceCallTimesOut() async throws {
        let client = HangingClient()
        let backstop = Task {
            try await Task.sleep(for: .seconds(90))
            await client.release()
        }
        defer { backstop.cancel() }
        let result = await runOnDevice(StudentNoteTask.self, client, note, timeoutMs: 50)
        let error = try #require(result.error)
        #expect(error.failure == .modelError)
        #expect(error.detail == "on-device call timed out after 0.05 s")
        #expect(error.underlying as? OnDeviceModelError == .timedOut)
        #expect(error.ms >= 45, "it waited for the deadline")
        // The runner came back while the call it made had not ended: it never waited for it.
        #expect(await client.calls == 1)
        #expect(await client.pending == 1)
        // The abandoned call ends only now, and nobody is waiting for it.
        await client.release()
        #expect(await client.pending == 0)
    }

    @Test func cancelledCallerStopsWaitingForAHungCall() async throws {
        let client = HangingClient()
        let waiting = Task { await runOnDevice(StudentNoteTask.self, client, note) }
        while await client.calls == 0 { await Task.yield() }
        waiting.cancel()
        let error = try #require(await waiting.value.error)
        #expect(error.failure == .modelError)
        #expect(error.underlying is CancellationError)
        #expect(await client.pending == 1)
        await client.release()
    }

    @Test func individualOnCloudRouteThrowsAtRuntime() async throws {
        // StudentNoteTask conforms only to OnDeviceTask, so `runCloud(StudentNoteTask.self, …)` does not compile.
        // What can be checked at run time: an individual task never goes by any other route, even a listed one.
        for route in [ModelRoute.cloud, .preferOnDevice] {
            #expect(throws: RouteNotAllowedError.self, "\(route)") {
                try assertRouteAllowed(
                    privacy: StudentNoteTask.privacy, allowedRoutes: StudentNoteTask.allowedRoutes, route: route)
            }
            #expect(throws: RouteNotAllowedError.self, "\(route)") {
                try assertRouteAllowed(
                    privacy: .individual, allowedRoutes: [.onDevice, .cloud, .preferOnDevice], route: route)
            }
        }
        #expect(throws: Never.self) {
            try assertRouteAllowed(
                privacy: StudentNoteTask.privacy, allowedRoutes: StudentNoteTask.allowedRoutes, route: .onDevice)
        }

        // The runner checks it before calling, for a task that reached the cloud route some other way.
        let client = FakeClient(text: #"{"text":"Ava M. did well."}"#, source: .inCloud)
        let error = try #require(await runCloud(SneakyIndividualTask.self, client, note, model: cloudModel).error)
        #expect(error.failure == .routeNotAllowed)
        #expect(error.ms == 0)
        #expect(await client.calls.isEmpty)
    }
}
