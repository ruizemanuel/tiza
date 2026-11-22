import Foundation
import Testing
@testable import TizaCore

// registry.json is the contract with shared/src/tasks/registry.ts. iOS ports only the four tasks it runs
// (read_boxes_view, student_note, note_template, class_message) and the plan_reteach parser; the cases of the other
// tasks are skipped by name. An `outputs.expect` is whatever the TypeScript parseOutput returns, extra keys included,
// so the typed output is compared, never the raw JSON. Every failure names its case.

/// The tasks whose prompts are not built on iOS: it never reads per box, arbitrates, writes tickets, classifies or
/// plans (plan D5 and D14).
private let promptsNotPorted: Set<String> = [
    "read_box", "arbitrate_box", "generate_ticket", "classify_errors", "plan_reteach",
]
/// The tasks whose parsers are not ported. plan_reteach's is: iOS shows a plan that already exists.
private let outputsNotPorted: Set<String> = ["read_box", "arbitrate_box", "generate_ticket", "classify_errors"]

private struct VectorError: Error, CustomStringConvertible {
    let description: String
}

private func taskId(_ raw: String) throws -> TaskId {
    guard let id = TaskId(rawValue: raw) else { throw VectorError(description: "unknown task \(raw)") }
    return id
}

/// The same scalars, not only canonically equivalent: the texts must match the registry letter by letter.
private func sameScalars(_ a: String, _ b: String) -> Bool {
    a.unicodeScalars.elementsEqual(b.unicodeScalars)
}

// MARK: - JSON shapes of the inputs

private struct MisconceptionTextJSON: Decodable {
    let name: String
    let explanation: String
    let hint: String

    var value: MisconceptionText { MisconceptionText(name: name, explanation: explanation, hint: hint) }
}

private struct ReadBoxesViewInputJSON: Decodable {
    struct Box: Decodable {
        let n: Int
        let type: AnswerType
    }
    let language: ClassLanguage
    let boxes: [Box]

    var value: ReadBoxesViewInput {
        ReadBoxesViewInput(boxes: boxes.map { (n: $0.n, type: $0.type) }, language: language)
    }
}

private struct StudentNoteInputJSON: Decodable {
    struct Facts: Decodable {
        let correct: Int
        let total: Int
        let shown: [String]
        let repeated: [String]
        let overcome: [String]
    }
    let language: ClassLanguage
    let studentName: String
    let facts: Facts

    var value: StudentNoteInput {
        StudentNoteInput(
            language: language, studentName: studentName,
            facts: NoteFacts(
                correct: facts.correct, total: facts.total, shown: facts.shown, repeated: facts.repeated,
                overcome: facts.overcome))
    }
}

private struct NoteTemplateInputJSON: Decodable {
    let language: ClassLanguage
    let groupKind: String
    let misconception: MisconceptionTextJSON?
    let total: Int

    func value() throws -> NoteTemplateInput {
        guard let kind = TemplateGroupKind(rawValue: groupKind) else {
            throw VectorError(description: "unknown groupKind \(groupKind)")
        }
        return NoteTemplateInput(language: language, groupKind: kind, misconception: misconception?.value, total: total)
    }
}

private struct ClassMessageInputJSON: Decodable {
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

    var value: ClassMessageInput {
        ClassMessageInput(
            language: language, topic: topic, submitted: submitted, total: total,
            groups: groups.map { ClassMessageGroup(label: $0.label, size: $0.size, mistake: $0.mistake) })
    }
}

// MARK: - JSON shapes of the expected outputs (extra keys are dropped by decoding)

private struct BoxesOutputJSON: Decodable {
    struct Answer: Decodable {
        let box: Int
        let text: String
    }
    let answers: [Answer]
}

private struct TextOutputJSON: Decodable {
    let text: String
}

private struct PlanOutputJSON: Decodable {
    struct Group: Decodable {
        let key: String
        let activity: String
        let exercises: [String]
    }
    struct Ticket: Decodable {
        struct Question: Decodable {
            let prompt: String
            let type: String
            let answer: String
            let acceptEquivalentFractions: Bool
        }
        struct Misconception: Decodable {
            let id: String
            let name: String
            let explanation: String
            let hint: String
        }
        struct Entry: Decodable {
            let question: Int
            let answer: String
            let misconceptionId: String
        }
        let questions: [Question]
        let misconceptions: [Misconception]
        let errorMap: [Entry]
    }
    let groups: [Group]
    let nextTicket: Ticket?

    var value: PlanReteachOutput {
        PlanReteachOutput(
            groups: groups.map { PlanReteachOutput.Group(key: $0.key, activity: $0.activity, exercises: $0.exercises) },
            nextTicket: nextTicket.map { t in
                PlanReteachOutput.TicketDraft(
                    questions: t.questions.map {
                        PlanReteachOutput.TicketDraft.Question(
                            prompt: $0.prompt, type: $0.type, answer: $0.answer,
                            acceptEquivalentFractions: $0.acceptEquivalentFractions)
                    },
                    misconceptions: t.misconceptions.map {
                        TizaCore.Misconception(id: $0.id, name: $0.name, explanation: $0.explanation, hint: $0.hint)
                    },
                    errorMap: t.errorMap.map {
                        PlanReteachOutput.TicketDraft.ErrorEntry(
                            question: $0.question, answer: $0.answer, misconceptionId: $0.misconceptionId)
                    })
            })
    }
}

// MARK: - The vectors

private struct PromptVector: Decodable {
    enum Input {
        case readBoxesView(ReadBoxesViewInput)
        case studentNote(StudentNoteInput)
        case noteTemplate(NoteTemplateInput)
        case classMessage(ClassMessageInput)
        case notPorted
    }
    let name: String
    let task: String
    let input: Input
    let system: String
    let userText: String
    let schema: JSONValue
    let inputLanguages: [String]

    private enum CodingKeys: String, CodingKey {
        case name, task, input, system, userText, schema, inputLanguages
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        task = try c.decode(String.self, forKey: .task)
        system = try c.decode(String.self, forKey: .system)
        userText = try c.decode(String.self, forKey: .userText)
        schema = try c.decode(JSONValue.self, forKey: .schema)
        inputLanguages = try c.decode([String].self, forKey: .inputLanguages)
        switch try taskId(task) {
        case .readBoxesView: input = .readBoxesView(try c.decode(ReadBoxesViewInputJSON.self, forKey: .input).value)
        case .studentNote: input = .studentNote(try c.decode(StudentNoteInputJSON.self, forKey: .input).value)
        case .noteTemplate: input = .noteTemplate(try c.decode(NoteTemplateInputJSON.self, forKey: .input).value())
        case .classMessage: input = .classMessage(try c.decode(ClassMessageInputJSON.self, forKey: .input).value)
        case .readBox, .arbitrateBox, .generateTicket, .classifyErrors, .planReteach: input = .notPorted
        }
    }
}

private struct OutputVector: Decodable {
    enum Expect {
        case boxes([(box: Int, text: String)]?)
        case text(String?)
        case plan(PlanReteachOutput?)
        case notPorted
    }
    let name: String
    let task: String
    let json: [String: JSONValue]
    let expect: Expect

    private enum CodingKeys: String, CodingKey {
        case name, task, json, expect
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        task = try c.decode(String.self, forKey: .task)
        json = try c.decode([String: JSONValue].self, forKey: .json)
        switch try taskId(task) {
        case .readBoxesView:
            let answers = try c.decode(BoxesOutputJSON?.self, forKey: .expect)?.answers
            expect = .boxes(answers?.map { (box: $0.box, text: $0.text) })
        case .studentNote, .noteTemplate, .classMessage:
            expect = .text(try c.decode(TextOutputJSON?.self, forKey: .expect)?.text)
        case .planReteach:
            expect = .plan(try c.decode(PlanOutputJSON?.self, forKey: .expect)?.value)
        case .readBox, .arbitrateBox, .generateTicket, .classifyErrors:
            expect = .notPorted
        }
    }
}

private struct RouteVector: Decodable {
    let name: String
    let task: String
    let route: String
    let allowed: Bool
}

private struct TaskEntry: Decodable {
    let privacy: String
    let allowedRoutes: [String]
}

private struct RegistryVectors: Decodable {
    let tasks: [String: TaskEntry]
    let prompts: [PromptVector]
    let outputs: [OutputVector]
    let routes: [RouteVector]
}

private struct BuiltPrompt {
    let system: String
    let userText: String
    let schema: JSONValue
    let inputLanguages: [String]
}

private func build<T: TizaTask>(_ task: T.Type, _ input: T.Input) -> BuiltPrompt {
    BuiltPrompt(
        system: T.system, userText: T.userText(input), schema: T.schema(input), inputLanguages: T.inputLanguages(input))
}

private func render(_ answers: [(box: Int, text: String)]?) -> String {
    guard let answers else { return "null" }
    return "[" + answers.map { "\($0.box): \(escapedScalars($0.text))" }.joined(separator: ", ") + "]"
}

@Suite struct RegistryVectorTests {
    @Test func promptsMatchRegistry() throws {
        let vectors: RegistryVectors = try decodeVectors("registry")
        var ran: [String: Int] = [:]
        var skipped: Set<String> = []
        for v in vectors.prompts {
            let built: BuiltPrompt
            switch v.input {
            case .readBoxesView(let input): built = build(ReadBoxesViewTask.self, input)
            case .studentNote(let input): built = build(StudentNoteTask.self, input)
            case .noteTemplate(let input): built = build(NoteTemplateTask.self, input)
            case .classMessage(let input): built = build(ClassMessageTask.self, input)
            case .notPorted:
                skipped.insert(v.task)
                continue
            }
            ran[v.task, default: 0] += 1
            #expect(
                sameScalars(built.system, v.system),
                "\(v.name): system\n got \(escapedScalars(built.system))\nwant \(escapedScalars(v.system))")
            #expect(
                sameScalars(built.userText, v.userText),
                "\(v.name): userText\n got \(escapedScalars(built.userText))\nwant \(escapedScalars(v.userText))")
            #expect(built.schema == v.schema, "\(v.name): schema")
            #expect(built.inputLanguages == v.inputLanguages, "\(v.name): inputLanguages")
        }
        // Every prompt case is either checked or skipped by name: a new task in the vectors fails here.
        #expect(skipped == promptsNotPorted)
        #expect(ran["read_boxes_view", default: 0] >= 4)
        #expect(ran["student_note", default: 0] >= 6)
        #expect(ran["note_template", default: 0] >= 7)
        #expect(ran["class_message", default: 0] >= 5)
    }

    @Test func outputsMatchRegistry() throws {
        let vectors: RegistryVectors = try decodeVectors("registry")
        var ran: [String: Int] = [:]
        var skipped: Set<String> = []
        for v in vectors.outputs {
            switch v.expect {
            case .boxes(let expected):
                #expect(render(ReadBoxesViewTask.parseOutput(v.json)?.answers) == render(expected), "\(v.name)")
            case .text(let expected):
                let got: TextOutput?
                switch try taskId(v.task) {
                case .studentNote: got = StudentNoteTask.parseOutput(v.json)
                case .noteTemplate: got = NoteTemplateTask.parseOutput(v.json)
                default: got = ClassMessageTask.parseOutput(v.json)
                }
                #expect(escapedScalars(got?.text) == escapedScalars(expected), "\(v.name)")
            case .plan(let expected):
                #expect(PlanReteachTask.parseOutput(v.json) == expected, "\(v.name)")
            case .notPorted:
                skipped.insert(v.task)
                continue
            }
            ran[v.task, default: 0] += 1
        }
        #expect(skipped == outputsNotPorted)
        #expect(ran["read_boxes_view", default: 0] >= 10)
        #expect(ran["student_note", default: 0] >= 29)
        #expect(ran["note_template", default: 0] >= 6)
        #expect(ran["class_message", default: 0] >= 17)
        #expect(ran["plan_reteach", default: 0] >= 13)
    }

    @Test func routesMatchRegistry() throws {
        let vectors: RegistryVectors = try decodeVectors("registry")
        #expect(Set(vectors.tasks.keys) == Set(TaskId.allCases.map(\.rawValue)))
        #expect(vectors.routes.count >= 27)
        for v in vectors.routes {
            let entry = try #require(vectors.tasks[v.task], "\(v.name)")
            let privacy = try #require(PrivacyClass(rawValue: entry.privacy), "\(v.name)")
            let allowedRoutes = try entry.allowedRoutes.map { try #require(ModelRoute(rawValue: $0), "\(v.name)") }
            let route = try #require(ModelRoute(rawValue: v.route), "\(v.name)")
            let allowed = (try? assertRouteAllowed(privacy: privacy, allowedRoutes: allowedRoutes, route: route)) != nil
            #expect(allowed == v.allowed, "\(v.name)")
        }

        // The ported tasks carry the registry's privacy class and routes.
        func check<T: TizaTask>(_ task: T.Type) {
            let entry = vectors.tasks[T.id.rawValue]
            #expect(T.privacy.rawValue == entry?.privacy, "\(T.id.rawValue): privacy")
            #expect(T.allowedRoutes.map(\.rawValue) == entry?.allowedRoutes, "\(T.id.rawValue): allowedRoutes")
        }
        check(ReadBoxesViewTask.self)
        check(StudentNoteTask.self)
        check(NoteTemplateTask.self)
        check(ClassMessageTask.self)
    }
}
