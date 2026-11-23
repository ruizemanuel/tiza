import Foundation
import Testing
@testable import TizaCore

// The Act section against the `act` section of web.json, which web/test/swiftVectors.test.ts generates from
// web/src/app/act/{noteFacts,fillTemplate,actInputs}.ts (Task 1); then what has no vector: the batch of notes of
// web/src/app/act/StudentNotes.tsx with fake clients. A note goes one student at a time on the device; the first
// expired deadline cuts the batch (Review Focus 4); a device without the model switches to one template per group
// (plan D8), with no name ever reaching the cloud; and every note is sealed with its noteAad. Every failure names its
// case, and every vector section has a floor on its case count.

// MARK: - JSON shapes

private struct QuestionJSON: Decodable {
    let n: Int
    let prompt: String
    let type: AnswerType
    let key: String
    let acceptEquivalentFractions: Bool
}

private struct MisconceptionJSON: Decodable {
    let id: String
    let name: String
    let explanation: String
    let hint: String
}

private struct ErrorMapJSON: Decodable {
    let question: Int
    let answer: String
    let misconceptionId: String
}

private struct TicketJSON: Decodable {
    let topic: String
    let grade: String
    let language: ClassLanguage
    let questions: [QuestionJSON]
    let misconceptions: [MisconceptionJSON]
    let errorMap: [ErrorMapJSON]

    var content: TicketContent {
        TicketContent(
            topic: topic, grade: grade, language: language,
            questions: questions.map {
                Question(n: $0.n, prompt: $0.prompt, type: $0.type, key: $0.key, acceptEquivalentFractions: $0.acceptEquivalentFractions)
            },
            misconceptions: misconceptions.map {
                Misconception(id: $0.id, name: $0.name, explanation: $0.explanation, hint: $0.hint)
            },
            errorMap: errorMap.map {
                ErrorMapEntry(question: $0.question, answer: $0.answer, misconceptionId: $0.misconceptionId)
            })
    }
}

private struct GroupJSON: Decodable {
    let key: String
    let seats: [Int]
}

/// A diagnosis as the vectors write it: `groupOf` is left out here, since it says the same as `groups`.
private struct DiagnosisJSON: Decodable {
    struct SeatsJSON: Decodable {
        let id: String
        let seats: [Int]
        let suggestedSeats: [Int]
    }
    struct UnclassifiedJSON: Decodable {
        let answer: String
        let seats: [Int]
    }
    struct QuestionDiagnosisJSON: Decodable {
        let n: Int
        let correct: [Int]
        let blank: [Int]
        let illegible: [Int]
        let unresolved: [Int]
        let misconceptions: [SeatsJSON]
        let unclassified: [UnclassifiedJSON]
    }
    let submitted: [Int]
    let missing: [Int]
    let questions: [QuestionDiagnosisJSON]
    let groups: [GroupJSON]

    func diagnosis(_ name: String) throws -> Diagnosis {
        let groups = try groups.map {
            GroupSeats(key: try #require(GroupKey(rawValue: $0.key), "\(name): group \($0.key)"), seats: $0.seats)
        }
        var groupOf: [Int: GroupKey] = [:]
        for group in groups {
            for seat in group.seats { groupOf[seat] = group.key }
        }
        return Diagnosis(
            submitted: submitted, missing: missing,
            questions: questions.map { q in
                QuestionDiagnosis(
                    n: q.n, correct: q.correct, blank: q.blank, illegible: q.illegible, unresolved: q.unresolved,
                    misconceptions: q.misconceptions.map {
                        MisconceptionSeats(id: $0.id, seats: $0.seats, suggestedSeats: $0.suggestedSeats)
                    },
                    unclassified: q.unclassified.map { UnclassifiedAnswer(answer: $0.answer, seats: $0.seats) })
            },
            groups: groups, groupOf: groupOf)
    }
}

private struct TicketDiagnosisJSON: Decodable {
    let ticket: TicketJSON
    let diagnosis: DiagnosisJSON

    func value(_ name: String) throws -> TicketDiagnosis {
        TicketDiagnosis(ticket: ticket.content, diagnosis: try diagnosis.diagnosis(name))
    }
}

private struct NoteFactsCase: Decodable {
    struct Expect: Decodable {
        let correct: Int
        let total: Int
        let shown: [String]
        let repeated: [String]
        let overcome: [String]
    }
    let name: String
    let current: TicketDiagnosisJSON
    let previous: [TicketDiagnosisJSON]
    let seat: Int
    let expect: Expect
}

private struct FillTemplateCase: Decodable {
    let name: String
    let template: String
    let studentName: String
    let expect: String
}

private struct SettledGroupsCase: Decodable {
    let name: String
    let diagnosis: DiagnosisJSON
    let expect: [GroupJSON]
}

private struct NoteTemplateInputCase: Decodable {
    struct Expect: Decodable {
        let language: ClassLanguage
        let groupKind: String
        let misconception: MisconceptionTextJSON?
        let total: Int
    }
    struct MisconceptionTextJSON: Decodable {
        let name: String
        let explanation: String
        let hint: String
    }
    let name: String
    let ticket: TicketJSON
    let key: String
    let expect: Expect
}

private struct ClassMessageInputCase: Decodable {
    struct Expect: Decodable {
        struct Group: Decodable {
            let label: String
            let size: Int
            let mistake: Bool
        }
        let language: ClassLanguage
        let topic: String
        let submitted: Int
        let total: Int
        let groups: [Group]
    }
    let name: String
    let ticket: TicketJSON
    let diagnosis: DiagnosisJSON
    let seatCount: Int
    let expect: Expect
}

private struct WebActVectors: Decodable {
    struct Act: Decodable {
        let noteFacts: [NoteFactsCase]
        let fillTemplate: [FillTemplateCase]
        let settledGroups: [SettledGroupsCase]
        let noteTemplateInput: [NoteTemplateInputCase]
        let classMessageInput: [ClassMessageInputCase]
    }
    let act: Act
}

private func actVectors() throws -> WebActVectors.Act {
    try decodeVectors("web", as: WebActVectors.self).act
}

/// A key of the vectors (`ready`, `close_look` or `m:<id>`) as a SettledKey.
private func settledKey(_ raw: String, _ name: String) throws -> SettledKey {
    let key = try #require(GroupKey(rawValue: raw), "\(name): key \(raw)")
    switch key {
    case .ready: return .ready
    case .closeLook: return .closeLook
    case .misconception(let id): return .misconception(id)
    case .toReview, .notSubmitted: throw VectorCaseError(description: "\(name): \(raw) is not a group with a result")
    }
}

private struct VectorCaseError: Error, CustomStringConvertible {
    let description: String
}

// MARK: - Summaries: two values are equal only if their lines are (strings by their scalars, as the web's ===).

private func summary(_ names: [String]) -> String {
    "[" + names.map(escapedScalars).joined(separator: ", ") + "]"
}

private func summary(_ f: NoteFacts) -> String {
    "\(f.correct)/\(f.total) shown=\(summary(f.shown)) repeated=\(summary(f.repeated)) overcome=\(summary(f.overcome))"
}

private func summary(_ groups: [(key: SettledKey, seats: [Int])]) -> [String] {
    groups.map { "\(escapedScalars($0.key.rawValue)) \($0.seats)" }
}

private func summary(_ m: MisconceptionText?) -> String {
    m.map { "\(escapedScalars($0.name)) \(escapedScalars($0.explanation)) \(escapedScalars($0.hint))" } ?? "null"
}

private func summary(_ i: NoteTemplateInput) -> String {
    "\(i.language.rawValue) \(i.groupKind.rawValue) \(summary(i.misconception)) total=\(i.total)"
}

private func summary(_ i: ClassMessageInput) -> String {
    let groups = i.groups.map { "\(escapedScalars($0.label)) \($0.size) mistake=\($0.mistake)" }
    return "\(i.language.rawValue) \(escapedScalars(i.topic)) \(i.submitted)/\(i.total) [\(groups.joined(separator: " | "))]"
}

// MARK: - A ticket and a class for the batch

private let classId = "class-1"
private let ticketId = "TCKT0001"
private let cloudModel = "gemini-3.5-flash-lite"
private let createdAt = 1_800_000_000_000.0
private let classKey = Data((0..<32).map { UInt8($0) })

/// Four questions and two errors, in Spanish.
private let actTicket = TicketContent(
    topic: "Fracciones", grade: "5", language: .es,
    questions: (1...4).map { Question(n: $0, prompt: "P\($0)", type: .integer, key: "\($0)", acceptEquivalentFractions: false) },
    misconceptions: [
        Misconception(id: "m1", name: "Suma partes", explanation: "Suma numerador y denominador.", hint: "Usá tiras."),
        Misconception(id: "m2", name: "Resta al revés", explanation: "Resta el mayor del menor.", hint: "Recta numérica."),
    ],
    errorMap: [])

/// Seats 1 and 4 ready, 2 with m1, 3 to look at closely; 5 still to review and 6 did not submit: they get no note.
private let actDiagnosis = Diagnosis(
    submitted: [1, 2, 3, 4, 5], missing: [6],
    questions: (1...4).map { n in
        QuestionDiagnosis(
            n: n, correct: n == 2 ? [1, 4] : [1, 2, 4], blank: n == 3 ? [3] : [], illegible: [], unresolved: [5],
            misconceptions: [
                MisconceptionSeats(id: "m1", seats: n == 2 ? [2] : [], suggestedSeats: []),
                MisconceptionSeats(id: "m2", seats: [], suggestedSeats: []),
            ],
            unclassified: [])
    },
    groups: [
        GroupSeats(key: .ready, seats: [1, 4]), GroupSeats(key: .misconception("m1"), seats: [2]),
        GroupSeats(key: .closeLook, seats: [3]), GroupSeats(key: .toReview, seats: [5]),
        GroupSeats(key: .notSubmitted, seats: [6]),
    ],
    groupOf: [1: .ready, 4: .ready, 2: .misconception("m1"), 3: .closeLook, 5: .toReview, 6: .notSubmitted])

/// Seat 4 has no name on the roster: its note goes with its number in the class's language.
private let roster: [Int: String] = [1: "Ava M.", 2: "Bruno", 3: "Sofía", 5: "Lía", 6: "Tomás"]

private func batchInput(names: [Int: String] = roster, ticket: TicketContent = actTicket) -> NoteBatchInput {
    NoteBatchInput(
        classId: classId, ticketId: ticketId, current: TicketDiagnosis(ticket: ticket, diagnosis: actDiagnosis),
        previous: [], key: classKey, names: names)
}

/// A ticket of five questions and three errors in Spanish, as the class message that ran past Apple's window live;
/// `long` stretches every text the teacher writes.
private func windowTicket(long: Bool) -> TicketContent {
    let stretch = long ? " con una descripción más larga de lo habitual para el tema de la clase de hoy" : ""
    return TicketContent(
        topic: "Fracciones equivalentes y comparación de fracciones" + stretch, grade: "5.º", language: .es,
        questions: [
            Question(n: 1, prompt: "1/2 + 1/4", type: .fraction, key: "3/4", acceptEquivalentFractions: true),
            Question(n: 2, prompt: "¿Qué fracción es equivalente a 2/3? A) 4/6 B) 3/4 C) 2/6", type: .choice, key: "A", acceptEquivalentFractions: false),
            Question(n: 3, prompt: "3/5 de 20", type: .integer, key: "12", acceptEquivalentFractions: false),
            Question(n: 4, prompt: "Simplificá 6/8", type: .fraction, key: "3/4", acceptEquivalentFractions: false),
            Question(n: 5, prompt: "¿Cuál es mayor? A) 2/5 B) 3/7", type: .choice, key: "B", acceptEquivalentFractions: false),
        ],
        misconceptions: [
            Misconception(id: "m1", name: "Suma numeradores y denominadores" + stretch, explanation: "Suma por separado los numeradores y los denominadores.", hint: "Usá tiras de fracciones."),
            Misconception(id: "m2", name: "Compara solo los denominadores" + stretch, explanation: "Cree que el denominador más grande da la fracción mayor.", hint: "Usá la recta numérica."),
            Misconception(id: "m3", name: "No simplifica hasta la mínima expresión" + stretch, explanation: "Divide una sola vez y se detiene.", hint: "Buscá el máximo común divisor."),
        ],
        errorMap: [])
}

/// Six students: two ready, each error shown, one to look at closely; seat 5 showed two errors.
private let windowDiagnosis = Diagnosis(
    submitted: [1, 2, 3, 4, 5, 6], missing: [],
    questions: (1...5).map { n in
        QuestionDiagnosis(
            n: n, correct: [1, 4], blank: [], illegible: [], unresolved: [],
            misconceptions: [
                MisconceptionSeats(id: "m1", seats: n == 1 ? [2, 5] : [], suggestedSeats: []),
                MisconceptionSeats(id: "m2", seats: n == 5 ? [3, 5] : [], suggestedSeats: []),
                MisconceptionSeats(id: "m3", seats: n == 4 ? [6] : [], suggestedSeats: []),
            ],
            unclassified: [])
    },
    groups: [
        GroupSeats(key: .ready, seats: [1, 4]), GroupSeats(key: .misconception("m1"), seats: [2, 5]),
        GroupSeats(key: .misconception("m2"), seats: [3]), GroupSeats(key: .misconception("m3"), seats: [6]),
    ],
    groupOf: [:])

private struct Boom: Error {}

/// Answers each call by its route with `respond`, and keeps the calls it got. `hangAt`: the on-device call with that
/// index (from 0) never answers and ignores cancellation, until `release`.
private actor FakeClient: ModelClient {
    private(set) var calls: [ModelCall] = []
    private let respond: @Sendable (ModelCall) throws -> ModelResponse
    private let hangAt: Int?
    private var onDeviceCalls = 0
    private var parked: [CheckedContinuation<ModelResponse, any Error>] = []

    init(hangAt: Int? = nil, _ respond: @escaping @Sendable (ModelCall) throws -> ModelResponse) {
        self.hangAt = hangAt
        self.respond = respond
    }

    func generate(_ call: ModelCall) async throws -> ModelResponse {
        calls.append(call)
        if call.route == .onDevice {
            defer { onDeviceCalls += 1 }
            if onDeviceCalls == hangAt { return try await withCheckedThrowingContinuation { parked.append($0) } }
        }
        return try respond(call)
    }

    func calls(on route: ModelRoute) -> [ModelCall] {
        calls.filter { $0.route == route }
    }

    /// Lets the parked calls end, long after the runner gave up on them.
    func release() {
        for call in parked { call.resume(throwing: Boom()) }
        parked = []
    }
}

private let personalText = #"{"text": "Muy buen trabajo hoy."}"#
private let templateText = #"{"text": "¡Bien hecho, {name}! Seguimos con las fracciones."}"#

/// A note on the device and a template in the cloud, each from its own source.
private let answers: @Sendable (ModelCall) throws -> ModelResponse = { call in
    switch call.route {
    case .onDevice: ModelResponse(text: personalText, source: .onDevice)
    case .cloud: ModelResponse(text: templateText, source: .inCloud)
    case .preferOnDevice: throw Boom()
    }
}

/// What the batch saved, in order, the progress it reported and the turns it asked for: each model with the number of
/// cloud calls made before it.
private actor Sink {
    private(set) var notes: [NoteDoc] = []
    private(set) var progress: [String] = []
    private(set) var paced: [String] = []

    func save(_ note: NoteDoc) {
        notes.append(note)
    }

    func report(_ done: Int, _ total: Int) {
        progress.append("\(done)/\(total)")
    }

    func pace(_ model: String, after calls: Int) {
        paced.append("\(model) after \(calls)")
    }
}

private func run(
    _ input: NoteBatchInput, onDevice: Bool, client: FakeClient, sink: Sink, timeoutMs: Double = onDeviceTimeoutMs,
    online: Bool = true
) async -> NoteBatchOutcome {
    await writeNotes(
        input, onDevice: onDevice, client: client, cloudModel: cloudModel, timeoutMs: timeoutMs, online: { online },
        pace: { model in await sink.pace(model, after: await client.calls(on: .cloud).count) },
        now: { createdAt }, progress: { await sink.report($0, $1) }, save: { await sink.save($0) })
}

private func failed(_ seat: Int, _ reason: String) -> NoteFailure {
    NoteFailure(seat: seat, reason: reason)
}

/// Counts calls from a sendable closure: `next()` gives 1, 2, 3…
private final class CallCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func next() -> Int {
        lock.withLock {
            count += 1
            return count
        }
    }
}

/// The note's text, opened with the class key and the note's own noteAad.
private func opened(_ note: NoteDoc) throws -> String {
    try open(key: classKey, envelope: note.sealed, aad: noteAad(classId: classId, ticketId: ticketId, seat: note.seat))
}

@Suite struct ActTests {
    // MARK: - Vectors

    @Test func noteFactsMatchesWeb() throws {
        let cases = try actVectors().noteFacts
        #expect(cases.count >= 5)
        for c in cases {
            let got = noteFacts(
                try c.current.value(c.name), previous: try c.previous.map { try $0.value(c.name) }, seat: c.seat)
            let e = c.expect
            let expected = NoteFacts(correct: e.correct, total: e.total, shown: e.shown, repeated: e.repeated, overcome: e.overcome)
            #expect(summary(got) == summary(expected), "\(c.name)")
        }
    }

    @Test func fillTemplateMatchesWeb() throws {
        let cases = try actVectors().fillTemplate
        #expect(cases.count >= 4)
        for c in cases {
            #expect(escapedScalars(fillTemplate(c.template, name: c.studentName)) == escapedScalars(c.expect), "\(c.name)")
        }
    }

    @Test func settledGroupsMatchesWeb() throws {
        let cases = try actVectors().settledGroups
        #expect(cases.count >= 2)
        for c in cases {
            let expected = try c.expect.map { (key: try settledKey($0.key, c.name), seats: $0.seats) }
            #expect(summary(settledGroups(try c.diagnosis.diagnosis(c.name))) == summary(expected), "\(c.name)")
        }
    }

    @Test func noteTemplateInputMatchesWeb() throws {
        let cases = try actVectors().noteTemplateInput
        #expect(cases.count >= 4)
        for c in cases {
            let e = c.expect
            let expected = NoteTemplateInput(
                language: e.language,
                groupKind: try #require(TemplateGroupKind(rawValue: e.groupKind), "\(c.name): \(e.groupKind)"),
                misconception: e.misconception.map { MisconceptionText(name: $0.name, explanation: $0.explanation, hint: $0.hint) },
                total: e.total)
            let got = noteTemplateInput(c.ticket.content, try settledKey(c.key, c.name))
            #expect(summary(got) == summary(expected), "\(c.name)")
        }
    }

    @Test func classMessageInputMatchesWeb() throws {
        let cases = try actVectors().classMessageInput
        #expect(cases.count >= 2)
        for c in cases {
            let e = c.expect
            let expected = ClassMessageInput(
                language: e.language, topic: e.topic, submitted: e.submitted, total: e.total,
                groups: e.groups.map { ClassMessageGroup(label: $0.label, size: $0.size, mistake: $0.mistake) })
            let got = classMessageInput(c.ticket.content, try c.diagnosis.diagnosis(c.name), seatCount: c.seatCount)
            #expect(summary(got) == summary(expected), "\(c.name)")
        }
    }

    // MARK: - The batch of notes

    /// One student at a time on the device, in seat order, with their name and their facts; only the students of a
    /// group with a result, and nothing goes to the cloud.
    @Test func personalNotesGoOneAtATimeOnTheDevice() async throws {
        let client = FakeClient(answers)
        let sink = Sink()
        let outcome = await run(batchInput(), onDevice: true, client: client, sink: sink)

        #expect(outcome == NoteBatchOutcome(saved: 4, failed: 0, notAsked: 0, end: .complete))
        #expect(await client.calls(on: .cloud).isEmpty)
        let calls = await client.calls(on: .onDevice)
        #expect(calls.count == 4)
        #expect(calls.map(\.cloudModel) == [nil, nil, nil, nil])
        #expect(calls.map { $0.userText.contains("Student: Ava M.\n") } == [true, false, false, false])
        #expect(calls[1].userText.contains("Student: Bruno\n"))
        #expect(calls[1].userText.contains("Result: 3 of 4 questions correct."))
        #expect(calls[1].userText.contains(#"Misconceptions shown on this ticket: "Suma partes""#))
        #expect(calls[3].userText.contains("Student: N.º 4\n"), "a seat without a name goes with its number")
        #expect(await sink.notes.map(\.seat) == [1, 2, 3, 4])
        #expect(await sink.progress == ["0/4", "1/4", "2/4", "3/4", "4/4"])
    }

    /// The first expired deadline cuts the batch: the rest are not asked for, the batch does not switch to templates
    /// (a hung model is not a missing one, not even on the first note), and the notes already written stay (Review
    /// Focus 4). The runner's own deadline is exercised on the first note, where no answer races the timer (the full
    /// `swift test` starves the cooperative pool, see TaskRunnerTests); a later one comes as the runner reports it.
    @Test func timeoutStopsTheBatch() async throws {
        let hung = FakeClient(hangAt: 0, answers)
        let hungSink = Sink()
        let first = await run(batchInput(), onDevice: true, client: hung, sink: hungSink, timeoutMs: 50)
        await hung.release()
        #expect(
            first
                == NoteBatchOutcome(
                    saved: 0, failed: 1, notAsked: 3, end: .deviceStopped, failures: [failed(1, "model_error:timed_out")]))
        #expect(await hung.calls(on: .onDevice).count == 1, "no call after the deadline")
        #expect(await hung.calls(on: .cloud).isEmpty)
        #expect(await hungSink.notes.isEmpty)

        let later = FakeClient { call in
            if call.route == .onDevice && call.userText.contains("Student: Bruno\n") { throw OnDeviceModelError.timedOut }
            return try answers(call)
        }
        let laterSink = Sink()
        let second = await run(batchInput(), onDevice: true, client: later, sink: laterSink)
        #expect(
            second
                == NoteBatchOutcome(
                    saved: 1, failed: 1, notAsked: 2, end: .deviceStopped, failures: [failed(2, "model_error:timed_out")]))
        #expect(await later.calls(on: .onDevice).count == 2)
        #expect(await later.calls(on: .cloud).isEmpty)
        #expect(await laterSink.notes.map(\.seat) == [1])
        let timedOut = TaskError(failure: .modelError, detail: "", ms: 50, underlying: OnDeviceModelError.timedOut)
        #expect(noteBatchStop(after: timedOut) == .localTimedOut)
    }

    /// A device without the model (`assetsUnavailable`, which the app's client throws as `unavailable`): the batch
    /// switches to one template per group, written in the cloud, with each name filled in here, saved as templates
    /// from the cloud.
    @Test func assetsUnavailableSwitchesToTemplates() async throws {
        let client = FakeClient { call in
            if call.route == .onDevice { throw OnDeviceModelError.unavailable }
            return try answers(call)
        }
        let sink = Sink()
        let outcome = await run(batchInput(), onDevice: true, client: client, sink: sink)

        #expect(outcome == NoteBatchOutcome(saved: 4, failed: 0, notAsked: 0, end: .switchedToTemplates))
        #expect(await client.calls(on: .onDevice).count == 1, "availability is known by trying once")
        let cloud = await client.calls(on: .cloud)
        #expect(cloud.count == 3, "one template per group with a result")
        #expect(cloud.map(\.cloudModel) == [cloudModel, cloudModel, cloudModel])
        let notes = await sink.notes
        #expect(notes.map(\.seat) == [1, 4, 2, 3], "group by group")
        #expect(notes.allSatisfy { $0.kind == .template && $0.source == .inCloud })
        #expect(try notes.map(opened) == [
            "¡Bien hecho, Ava M.! Seguimos con las fracciones.", "¡Bien hecho, N.º 4! Seguimos con las fracciones.",
            "¡Bien hecho, Bruno! Seguimos con las fracciones.", "¡Bien hecho, Sofía! Seguimos con las fracciones.",
        ])
        let unavailable = TaskError(failure: .modelError, detail: "", ms: 1, underlying: OnDeviceModelError.unavailable)
        #expect(noteBatchStop(after: unavailable) == .localUnavailable)
        #expect(noteBatchStop(after: TaskError(failure: .badJson, detail: "", ms: 1)) == .none)
        #expect(noteBatchStop(after: TaskError(failure: .modelError, detail: "", ms: 1, underlying: Boom())) == .none)
    }

    /// Ruling R17d: a first note that comes back as text, not JSON (`bad_json`), means the model answered, so it counts
    /// like any later failure: no switch to templates (so no session flag), online or offline, and the batch goes on.
    /// Ruling R17g: it is asked again once first, and failing twice it counts as one failure.
    @Test func aFirstNoteThatIsNotJsonOnlyCounts() async throws {
        for online in [true, false] {
            let client = FakeClient { call in
                if call.route == .onDevice && call.userText.contains("Student: Ava M.\n") {
                    return ModelResponse(text: "Claro: muy buen trabajo hoy.", source: .onDevice)
                }
                return try answers(call)
            }
            let sink = Sink()
            let outcome = await run(batchInput(), onDevice: true, client: client, sink: sink, online: online)
            #expect(
                outcome
                    == NoteBatchOutcome(
                        saved: 3, failed: 1, notAsked: 0, end: .complete,
                        failures: [failed(1, "bad_json:no_json_object")], retried: [failed(1, "bad_json:no_json_object")]),
                "online \(online)")
            #expect(await client.calls(on: .onDevice).count == 5, "seat 1 asked twice")
            #expect(await client.calls(on: .cloud).isEmpty)
            #expect(await sink.notes.map(\.seat) == [2, 3, 4])
        }
    }

    /// Ruling R17g (live walk-through W1: Apple's model sometimes answers a note with no JSON object at all): a note
    /// whose answer is `bad_json` for want of an object (`no_json_object`, `malformed_json`) is asked again once, with
    /// a fresh call, before it counts; saved if the second answer holds up.
    @Test func aNoteWithoutJsonIsAskedAgainOnceAndSaved() async throws {
        for (first, rule) in [("Claro: muy buen trabajo hoy.", "no_json_object"), ("{\"text\": \"Muy\nbien.\"}", "malformed_json")] {
            let asked = CallCounter()
            let client = FakeClient { call in
                if call.route == .onDevice && call.userText.contains("Student: Bruno\n") && asked.next() == 1 {
                    return ModelResponse(text: first, source: .onDevice)
                }
                return try answers(call)
            }
            let sink = Sink()
            let outcome = await run(batchInput(), onDevice: true, client: client, sink: sink)
            #expect(
                outcome
                    == NoteBatchOutcome(
                        saved: 4, failed: 0, notAsked: 0, end: .complete, retried: [failed(2, "bad_json:\(rule)")]),
                "\(rule)")
            #expect(await client.calls(on: .onDevice).count == 5)
            #expect(await sink.notes.map(\.seat) == [1, 2, 3, 4])
            #expect(await sink.progress == ["0/4", "1/4", "2/4", "3/4", "4/4"], "a retried note counts once")
        }
    }

    /// Ruling R17g: only a missing object is asked again. An answer that broke a note rule, came with other text
    /// around the object, or came from another source, counts at once, as do model errors (no retry).
    @Test func aRuleFailureIsNotAskedAgain() async throws {
        let answersNotRetried: [(String, InferenceSource, String)] = [
            (#"{"text": "Querida [familia de Bruno], muy buen trabajo hoy."}"#, .onDevice, "bad_json:bracketed"),
            (#"Esta es la nota: {"text": "Muy buen trabajo hoy."}"#, .onDevice, "bad_json:text_around_object"),
            (personalText, .inCloud, "route_violation"),
        ]
        for (text, source, reason) in answersNotRetried {
            let client = FakeClient { call in
                if call.route == .onDevice && call.userText.contains("Student: Bruno\n") {
                    return ModelResponse(text: text, source: source)
                }
                return try answers(call)
            }
            let outcome = await run(batchInput(), onDevice: true, client: client, sink: Sink())
            #expect(
                outcome == NoteBatchOutcome(saved: 3, failed: 1, notAsked: 0, end: .complete, failures: [failed(2, reason)]),
                "\(reason)")
            #expect(await client.calls(on: .onDevice).count == 4, "\(reason): seat 2 asked once")
        }
    }

    /// Ruling R17d: a first note from a source that is not the device's (`route_violation`) counts too; with the next
    /// one failing as well, two in a row stop the batch, and nothing goes to the cloud.
    @Test func aRouteViolationOnTheFirstNoteOnlyCounts() async throws {
        let client = FakeClient { call in
            if call.route == .onDevice { return ModelResponse(text: personalText, source: .inCloud) }
            return try answers(call)
        }
        let sink = Sink()
        let outcome = await run(batchInput(), onDevice: true, client: client, sink: sink)
        #expect(
            outcome
                == NoteBatchOutcome(
                    saved: 0, failed: 2, notAsked: 2, end: .checksFailed,
                    failures: [failed(1, "route_violation"), failed(2, "route_violation")]))
        #expect(await client.calls(on: .onDevice).count == 2)
        #expect(await client.calls(on: .cloud).isEmpty)
    }

    /// As StudentNotes.tsx's `inARow >= 2`: the second failure in a row ends the batch, and the rest are not asked for
    /// (no templates: the next batch tries the device again). A note the model wrote resets the count; one it wrote
    /// that could not be sealed still does, since only the model's failures count. When every failure of the run was
    /// an answer that failed the note's checks (`bad_json`, `route_violation`), the batch ends as `checksFailed`, not as
    /// a model that stopped (live walk-through W1); each failed note carries its seat and why.
    @Test func twoFailuresInARowStopTheBatch() async throws {
        let notJson: @Sendable (ModelCall) throws -> ModelResponse = { call in
            let failing = ["Student: Bruno\n", "Student: Sofía\n"].contains { call.userText.contains($0) }
            if call.route == .onDevice && failing { return ModelResponse(text: "Claro.", source: .onDevice) }
            return try answers(call)
        }
        let stopped = FakeClient(notJson)
        let stoppedSink = Sink()
        let cut = await run(batchInput(), onDevice: true, client: stopped, sink: stoppedSink)
        #expect(
            cut
                == NoteBatchOutcome(
                    saved: 1, failed: 2, notAsked: 1, end: .checksFailed,
                    failures: [failed(2, "bad_json:no_json_object"), failed(3, "bad_json:no_json_object")],
                    retried: [failed(2, "bad_json:no_json_object"), failed(3, "bad_json:no_json_object")]))
        #expect(await stopped.calls(on: .onDevice).count == 5, "seats 2 and 3 asked twice, seat 4 not asked for")
        #expect(await stopped.calls(on: .cloud).isEmpty)
        #expect(await stoppedSink.notes.map(\.seat) == [1])
        #expect(await stoppedSink.progress == ["0/4", "1/4", "2/4", "3/4"])

        // Seats 2 and 4 fail, 3 between them: never two in a row.
        let apart = FakeClient { call in
            let failing = ["Student: Bruno\n", "Student: N.º 4\n"].contains { call.userText.contains($0) }
            if call.route == .onDevice && failing { return ModelResponse(text: "Claro.", source: .onDevice) }
            return try answers(call)
        }
        let apartSink = Sink()
        #expect(await run(batchInput(), onDevice: true, client: apart, sink: apartSink)
            == NoteBatchOutcome(
                saved: 2, failed: 2, notAsked: 0, end: .complete,
                failures: [failed(2, "bad_json:no_json_object"), failed(4, "bad_json:no_json_object")],
                retried: [failed(2, "bad_json:no_json_object"), failed(4, "bad_json:no_json_object")]))
        #expect(await apart.calls(on: .onDevice).count == 6)

        // A model error and then an answer that fails the checks: the model is what stopped.
        let mixed = FakeClient { call in
            if call.route == .onDevice && call.userText.contains("Student: Bruno\n") { throw Boom() }
            if call.route == .onDevice && call.userText.contains("Student: Sofía\n") {
                return ModelResponse(text: "Claro.", source: .onDevice)
            }
            return try answers(call)
        }
        let mixedCut = await run(batchInput(), onDevice: true, client: mixed, sink: Sink())
        #expect(mixedCut.end == .deviceStopped && mixedCut.failed == 2 && mixedCut.notAsked == 1)
        #expect(mixedCut.retried == [failed(3, "bad_json:no_json_object")], "a model error is not asked again")

        // With a key that seals nothing, a note the model wrote fails to be saved but is not a failure of the model:
        // seat 1's does not start the count (the cut still waits for seats 2 and 3), and with the model writing every
        // note the batch neither stops nor switches to templates on the first note.
        var badKey = batchInput()
        badKey.key = Data(repeating: 7, count: 16)
        let unsealed = FakeClient(notJson)
        let unsealedSink = Sink()
        #expect(await run(badKey, onDevice: true, client: unsealed, sink: unsealedSink)
            == NoteBatchOutcome(
                saved: 0, failed: 3, notAsked: 1, end: .checksFailed,
                failures: [
                    failed(1, "seal_failed"), failed(2, "bad_json:no_json_object"), failed(3, "bad_json:no_json_object"),
                ],
                retried: [failed(2, "bad_json:no_json_object"), failed(3, "bad_json:no_json_object")]))
        #expect(await unsealed.calls(on: .onDevice).count == 5)
        let sealingOnly = FakeClient(answers)
        #expect(await run(badKey, onDevice: true, client: sealingOnly, sink: Sink())
            == NoteBatchOutcome(
                saved: 0, failed: 4, notAsked: 0, end: .complete, failures: (1...4).map { failed($0, "seal_failed") }))
        #expect(await sealingOnly.calls(on: .onDevice).count == 4)
    }

    /// Ruling R17d: when the model did not answer the first note (`model_error`), online, the batch switches to
    /// templates (and the app flags the session); after a first note written, a single failure only counts.
    @Test func aDeviceFailureOnTheFirstNoteSwitchesLaterOnesOnlyCount() async throws {
        let first = FakeClient { call in
            if call.route == .onDevice { throw Boom() }
            return try answers(call)
        }
        let firstSink = Sink()
        let switched = await run(batchInput(), onDevice: true, client: first, sink: firstSink)
        #expect(switched == NoteBatchOutcome(saved: 4, failed: 0, notAsked: 0, end: .switchedToTemplates))
        #expect(await first.calls(on: .onDevice).count == 1)

        let later = FakeClient { call in
            if call.route == .onDevice && call.userText.contains("Student: Bruno\n") { throw Boom() }
            return try answers(call)
        }
        let laterSink = Sink()
        let counted = await run(batchInput(), onDevice: true, client: later, sink: laterSink)
        #expect(counted.saved == 3 && counted.failed == 1 && counted.notAsked == 0 && counted.end == .complete)
        #expect(counted.failures.map(\.seat) == [2])
        #expect(counted.failures.allSatisfy { $0.reason.hasPrefix("model_error:") })
        #expect(await later.calls(on: .onDevice).count == 4)
        #expect(await later.calls(on: .cloud).isEmpty)
        #expect(await laterSink.notes.map(\.seat) == [1, 3, 4])
    }

    /// Ruling R17d: offline, the batch never switches to cloud templates, which could not be written; a device without
    /// the model, or a first note the model did not answer, ends the batch with the device's failure text (no flag).
    @Test func offlineTheBatchNeverSwitchesToTemplates() async throws {
        let unavailable = FakeClient { call in
            if call.route == .onDevice { throw OnDeviceModelError.unavailable }
            return try answers(call)
        }
        let unavailableSink = Sink()
        #expect(
            await run(batchInput(), onDevice: true, client: unavailable, sink: unavailableSink, online: false)
                == NoteBatchOutcome(
                    saved: 0, failed: 1, notAsked: 3, end: .deviceStopped,
                    failures: [failed(1, "model_error:unavailable")]))
        #expect(await unavailable.calls(on: .onDevice).count == 1)
        #expect(await unavailable.calls(on: .cloud).isEmpty)
        #expect(await unavailableSink.notes.isEmpty)

        let silent = FakeClient { call in
            if call.route == .onDevice { throw Boom() }
            return try answers(call)
        }
        let stopped = await run(batchInput(), onDevice: true, client: silent, sink: Sink(), online: false)
        #expect(stopped.saved == 0 && stopped.failed == 1 && stopped.notAsked == 3 && stopped.end == .deviceStopped)
        #expect(await silent.calls(on: .cloud).isEmpty)

        // The model goes missing after a note written: the rest are not asked for, still without the cloud.
        let gone = FakeClient { call in
            if call.route == .onDevice && !call.userText.contains("Student: Ava M.\n") {
                throw OnDeviceModelError.unavailable
            }
            return try answers(call)
        }
        #expect(
            await run(batchInput(), onDevice: true, client: gone, sink: Sink(), online: false)
                == NoteBatchOutcome(
                    saved: 1, failed: 1, notAsked: 2, end: .deviceStopped,
                    failures: [failed(2, "model_error:unavailable")]))
        #expect(await gone.calls(on: .cloud).isEmpty)
    }

    /// Online, the model going missing after a note written switches the rest to templates, as on the first note.
    @Test func theModelGoingMissingLaterSwitchesTheRest() async throws {
        let gone = FakeClient { call in
            if call.route == .onDevice && !call.userText.contains("Student: Ava M.\n") {
                throw OnDeviceModelError.unavailable
            }
            return try answers(call)
        }
        let sink = Sink()
        let outcome = await run(batchInput(), onDevice: true, client: gone, sink: sink)
        #expect(outcome == NoteBatchOutcome(saved: 4, failed: 0, notAsked: 0, end: .switchedToTemplates))
        #expect(await sink.notes.map(\.seat) == [1, 4, 2, 3])
        #expect(await sink.notes.map(\.kind) == [.personal, .template, .template, .template])
    }

    /// R4 (core review M2): each template call waits for its model's turn on the app's pacer first, so two calls to
    /// one model from this iPhone stay 4 s apart. Notes on the device are not paced.
    @Test func templateCallsArePaced() async throws {
        let client = FakeClient(answers)
        let sink = Sink()
        _ = await run(batchInput(), onDevice: false, client: client, sink: sink)
        #expect(await sink.paced == ["\(cloudModel) after 0", "\(cloudModel) after 1", "\(cloudModel) after 2"])

        let onDevice = Sink()
        _ = await run(batchInput(), onDevice: true, client: FakeClient(answers), sink: onDevice)
        #expect(await onDevice.paced.isEmpty)
    }

    /// Live walk-through W1: why a note failed is named by its code and the rule it broke, so the log can say it
    /// without the note's text or the model's answer. The JSON wrapper Apple's model writes, when it is not an object
    /// alone, is told apart: no object, text around one, a fence never closed, or JSON that does not parse (a line
    /// break typed inside the string is one).
    @Test func aFailedNoteSaysWhyByCodeAndRule() async throws {
        let note = StudentNoteInput(
            language: .es, studentName: "Ava M.",
            facts: noteFacts(TicketDiagnosis(ticket: actTicket, diagnosis: actDiagnosis), previous: [], seat: 1))
        let cases: [(answer: String, reason: String)] = [
            ("Claro: muy buen trabajo hoy.", "bad_json:no_json_object"),
            (#"Esta es la nota: {"text": "Muy buen trabajo hoy."}"#, "bad_json:text_around_object"),
            ("{\"text\": \"Muy buen trabajo hoy.\nSeguí así.\"}", "bad_json:malformed_json"),
            ("```json\n{\"text\": \"Muy buen trabajo hoy.\"}", "bad_json:fence_not_closed"),
            (#"{"note": "Muy buen trabajo hoy."}"#, "bad_json:no_text"),
            (#"{"text": "Querida [familia de Ava], muy buen trabajo hoy."}"#, "bad_json:bracketed"),
            (#"{"text": "Muy buen trabajo hoy.\nMs. [Last Name]"}"#, "bad_json:bracketed"),
            (#"{"text": "Muy buen trabajo hoy, {student}."}"#, "bad_json:braced_marker"),
            (#"{"text": "Sincerely,\n[Teacher's Name]"}"#, "bad_json:only_sign_off"),
        ]
        for c in cases {
            let client = FakeClient { _ in ModelResponse(text: c.answer, source: .onDevice) }
            guard case .failure(let error) = await runOnDevice(StudentNoteTask.self, client, note) else {
                Issue.record("\(c.answer) was taken")
                continue
            }
            #expect(noteFailureReason(error) == c.reason, "\(c.answer)")
        }
        // What the rules take: an escaped line break, a fence closed, and an ending that is not a letter's sign-off
        // ("Have a great day!", "Goodbye!" stay in the note); a sign-off with a blank is taken off.
        let taken: [(answer: String, text: String)] = [
            (#"{"text": "Muy buen trabajo hoy.\nSeguí así."}"#, "Muy buen trabajo hoy.\nSeguí así."),
            ("```json\n{\"text\": \"Muy buen trabajo hoy.\"}\n```", "Muy buen trabajo hoy."),
            (#"{"text": "Great work today. Have a great day!"}"#, "Great work today. Have a great day!"),
            (#"{"text": "Great work today. Goodbye!"}"#, "Great work today. Goodbye!"),
            (#"{"text": "Great work today.\nSincerely,\n[Teacher's Name]"}"#, "Great work today."),
        ]
        for c in taken {
            let client = FakeClient { _ in ModelResponse(text: c.answer, source: .onDevice) }
            let result = await runOnDevice(StudentNoteTask.self, client, note)
            #expect((try? result.get().output.text) == c.text, "\(c.answer)")
        }
        // A template may carry {name}, and only that.
        #expect(NoteTemplateTask.rejection(["text": .string("¡Bien hecho, {name}!")]) == nil)
        #expect(NoteTemplateTask.rejection(["text": .string("¡Bien hecho, {nombre}!")]) == "braced_marker")
        // The model's failures: its deadline, no model, a route refused, and any other error by its domain and code.
        let reasons = [
            TaskError(failure: .modelError, detail: "", ms: 1, underlying: OnDeviceModelError.timedOut),
            TaskError(failure: .modelError, detail: "", ms: 1, underlying: OnDeviceModelError.unavailable),
            TaskError(failure: .modelError, detail: "", ms: 1, underlying: NSError(domain: "GenerationError", code: 3)),
            TaskError(failure: .routeViolation, detail: "", ms: 1),
            TaskError(failure: .privacyViolation, detail: "", ms: 0),
        ].map(noteFailureReason)
        #expect(reasons == [
            "model_error:timed_out", "model_error:unavailable", "model_error:GenerationError#3", "route_violation",
            "privacy_violation",
        ])
    }

    /// The template calls carry no name: the fake client receives the texts, and none contains a name of the roster
    /// (the names go in on this iPhone). A ticket whose text carries a name sends nothing.
    @Test func templateNeverCarriesAName() async throws {
        let client = FakeClient(answers)
        let sink = Sink()
        let outcome = await run(batchInput(), onDevice: false, client: client, sink: sink)

        #expect(outcome == NoteBatchOutcome(saved: 4, failed: 0, notAsked: 0, end: .complete))
        #expect(await client.calls(on: .onDevice).isEmpty)
        let cloud = await client.calls(on: .cloud)
        #expect(cloud.count == 3)
        let names = Array(roster.values)
        for call in cloud {
            #expect(!forbiddenMatcher(names)(call.userText))
            #expect(!forbiddenMatcher(names)(call.system))
            for name in names { #expect(!call.userText.contains(name), "\(name) in a template call") }
            #expect(!call.userText.contains("N.º 4"), "nor a seat number")
        }
        #expect(try opened(await sink.notes[0]) == "¡Bien hecho, Ava M.! Seguimos con las fracciones.")

        // A misconception the teacher wrote with a student's name in it: the runner refuses that group's call.
        var named = actTicket
        named.misconceptions[0].hint = "Como hizo Bruno, usá tiras."
        let refused = FakeClient(answers)
        let refusedSink = Sink()
        let partial = await run(batchInput(ticket: named), onDevice: false, client: refused, sink: refusedSink)
        #expect(
            partial
                == NoteBatchOutcome(
                    saved: 3, failed: 1, notAsked: 0, end: .complete, failures: [failed(2, "privacy_violation")]))
        #expect(await refused.calls(on: .cloud).count == 2, "the group of m1 sent nothing")
        #expect(await refusedSink.notes.map(\.seat) == [1, 4, 3])
    }

    /// Each note is sealed with the class key bound to noteAad(classId, ticketId, seat) and saved as the web's
    /// NoteDoc, with its kind, its real source and its time: another seat's AAD does not open it.
    @Test func noteSealsWithNoteAad() async throws {
        let client = FakeClient(answers)
        let sink = Sink()
        _ = await run(batchInput(), onDevice: true, client: client, sink: sink)

        let notes = await sink.notes
        #expect(notes.count == 4)
        for note in notes {
            #expect(note.ticketId == ticketId)
            #expect(note.classId == classId)
            #expect(note.kind == .personal)
            #expect(note.source == .onDevice)
            #expect(note.createdAt == createdAt)
            #expect(try opened(note) == "Muy buen trabajo hoy.")
            let otherSeat = try noteAad(classId: classId, ticketId: ticketId, seat: note.seat + 1)
            #expect(throws: EnvelopeError.authFailed) { try open(key: classKey, envelope: note.sealed, aad: otherSeat) }
            let otherTicket = try noteAad(classId: classId, ticketId: "TCKT0002", seat: note.seat)
            #expect(throws: EnvelopeError.authFailed) { try open(key: classKey, envelope: note.sealed, aad: otherTicket) }
        }
        // Each note has its own nonce.
        #expect(Set(notes.map(\.sealed)).count == notes.count)
    }

    /// Without a group with a result there is nothing to write, and no call.
    @Test func noSettledGroupNoCall() async {
        var input = batchInput()
        input.current.diagnosis.groups = [GroupSeats(key: .toReview, seats: [1, 2]), GroupSeats(key: .notSubmitted, seats: [3])]
        let client = FakeClient(answers)
        let sink = Sink()
        #expect(await run(input, onDevice: true, client: client, sink: sink) == NoteBatchOutcome(saved: 0, failed: 0, notAsked: 0, end: .complete))
        #expect(await client.calls.isEmpty)
    }

    // MARK: - Apple's context window

    /// What the client sends Apple's model, built here as the client builds it (the task's instructions, its text and
    /// the schema line), fits Apple's 4,096-token session window together with the response limit, counted at three
    /// characters a token, the low end of Apple's figure for English and Spanish. For a realistic ticket of five
    /// questions and six students, like the class message that ran past the window live (Step 5), the prompt is
    /// under a fifth of the window, so what filled the window was the answer, which the limit now bounds. A class
    /// with every text stretched still fits.
    @Test func onDevicePromptsFitTheWindowWithTheResponseLimit() {
        for long in [false, true] {
            let ticket = windowTicket(long: long)
            let message = classMessageInput(ticket, windowDiagnosis, seatCount: 6)
            let messageTokens = estimatedOnDeviceTokens(ClassMessageTask.system)
                + estimatedOnDeviceTokens(
                    onDeviceSessionPrompt(userText: ClassMessageTask.userText(message), schema: ClassMessageTask.schema(message)))
            let facts = noteFacts(TicketDiagnosis(ticket: ticket, diagnosis: windowDiagnosis), previous: [], seat: 5)
            let note = StudentNoteInput(language: .es, studentName: "Valentina Rodríguez Fernández", facts: facts)
            let noteTokens = estimatedOnDeviceTokens(StudentNoteTask.system)
                + estimatedOnDeviceTokens(
                    onDeviceSessionPrompt(userText: StudentNoteTask.userText(note), schema: StudentNoteTask.schema(note)))
            #expect(messageTokens + onDeviceResponseTokenLimit <= onDeviceContextTokens, "long \(long): message \(messageTokens)")
            #expect(noteTokens + onDeviceResponseTokenLimit <= onDeviceContextTokens, "long \(long): note \(noteTokens)")
            if !long {
                #expect(messageTokens < onDeviceContextTokens / 5, "the live class message: \(messageTokens)")
                #expect(noteTokens < onDeviceContextTokens / 5, "a note: \(noteTokens)")
            }
        }
    }

    /// The prompt the client sends is the task's text and then its schema on one line, the schema the instructions
    /// refer to; and the response limit leaves room for the longest text the rules ask for: five sentences of a
    /// message, as JSON, take under half of it.
    @Test func theSessionPromptAndTheResponseLimit() {
        #expect(onDeviceSessionPrompt(userText: "Write.", schema: textSchema)
            == #"Write.\#n\#nJSON schema: {"properties":{"text":{"type":"string"}},"required":["text"],"type":"object"}"#)
        let longest = #"{"text": "El ticket de hoy fue sobre fracciones equivalentes y comparación de fracciones, y lo entregaron los seis alumnos del curso. Dos alumnos ya están listos para avanzar con el tema. Dos alumnos van a trabajar en sumar fracciones con un denominador común, y otro va a practicar cómo comparar fracciones con la recta numérica. Con un alumno vamos a mirar de cerca sus respuestas para acompañarlo mejor. La próxima clase vamos a repasar estas ideas con tiras de fracciones y ejercicios cortos."}"#
        #expect(estimatedOnDeviceTokens(longest) * 2 <= onDeviceResponseTokenLimit, "\(estimatedOnDeviceTokens(longest))")
    }
}
