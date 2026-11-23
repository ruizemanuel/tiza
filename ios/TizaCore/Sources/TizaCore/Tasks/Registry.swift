// Port of shared/src/tasks/registry.ts for the tasks iOS runs: each AI call defined once, with its privacy class,
// its routes, its instructions, its text, its schema and its output parser. The texts are in Prompts.swift, and
// registry.json is the contract. Every call goes through the runner (TaskRunner.swift), the only way out to a model.

public enum PrivacyClass: String, Sendable {
    case imagenAnonima = "imagen_anonima", textoAnonimo = "texto_anonimo", individual
}

/// `preferOnDevice`: the device's model if it is available and, if not, the cloud's (spec §6.7).
public enum ModelRoute: String, Sendable {
    case onDevice = "on_device", cloud, preferOnDevice = "prefer_on_device"
}

public enum TaskId: String, Sendable, CaseIterable {
    case readBox = "read_box", readBoxesView = "read_boxes_view", arbitrateBox = "arbitrate_box"
    case generateTicket = "generate_ticket", classifyErrors = "classify_errors", planReteach = "plan_reteach"
    case studentNote = "student_note", noteTemplate = "note_template", classMessage = "class_message"
}

public protocol TizaTask {
    associatedtype Input: Sendable
    associatedtype Output: Sendable
    static var id: TaskId { get }
    static var privacy: PrivacyClass { get }
    /// The registry's list: the runner refuses any other route at run time (`assertRouteAllowed`).
    static var allowedRoutes: [ModelRoute] { get }
    static var system: String { get }
    static func userText(_ input: Input) -> String
    static func schema(_ input: Input) -> JSONValue
    /// The languages of the call's texts, for the on-device session.
    static func inputLanguages(_ input: Input) -> [String]
    /// The object with its type, or nil if its shape is not the schema's. It does not look at the values, except in
    /// the notes, the templates and the class message: a text with a marker copied from the instructions is nil too.
    static func parseOutput(_ json: [String: JSONValue]) -> Output?
    /// Why `parseOutput` refuses the object, by the name of the rule it breaks (never its text); nil where the task
    /// names no rule. The runner puts it in the `bad_json` error (`TaskError.rule`).
    static func rejection(_ json: [String: JSONValue]) -> String?
}

extension TizaTask {
    public static func rejection(_ json: [String: JSONValue]) -> String? { nil }
}

/// What `runCloud` runs. Only tasks with `cloud` in `allowedRoutes` conform.
public protocol CloudTask: TizaTask {}
/// What `runOnDevice` runs. Only tasks with `on_device` in `allowedRoutes` conform.
public protocol OnDeviceTask: TizaTask {}
/// What `runPreferOnDevice` runs. Only tasks with `prefer_on_device` in `allowedRoutes` conform.
public protocol PreferOnDeviceTask: TizaTask {}

public struct RouteNotAllowedError: Error, Equatable, Sendable, CustomStringConvertible {
    public var description: String
}

/// Throws if the route is not in `allowedRoutes`, or if `privacy` is `individual` and the route is not `onDevice`: an
/// individual task never goes to the cloud, not even by preferring the device (which falls back to the cloud when
/// there is no local model).
public func assertRouteAllowed(privacy: PrivacyClass, allowedRoutes: [ModelRoute], route: ModelRoute) throws {
    guard allowedRoutes.contains(route) else {
        let listed = allowedRoutes.map(\.rawValue).joined(separator: ", ")
        throw RouteNotAllowedError(description: "route \(route.rawValue) is not in allowedRoutes [\(listed)]")
    }
    if privacy == .individual && route != .onDevice {
        throw RouteNotAllowedError(
            description: "an individual task only runs on the device, never by \(route.rawValue)")
    }
}

// MARK: - Inputs and outputs

public struct ReadBoxesViewInput: Sendable {
    public var boxes: [(n: Int, type: AnswerType)]
    public var language: ClassLanguage

    public init(boxes: [(n: Int, type: AnswerType)], language: ClassLanguage) {
        self.boxes = boxes
        self.language = language
    }
}

public struct ReadBoxesViewOutput: Sendable {
    /// `box` is a position in the image, from 1 at the left; that it is in 1..n, once each, is the caller's check.
    public var answers: [(box: Int, text: String)]

    public init(answers: [(box: Int, text: String)]) {
        self.answers = answers
    }
}

/// What a student's note shows: their correct answers on this ticket and the names of their misconceptions.
public struct NoteFacts: Equatable, Sendable {
    public var correct: Int
    public var total: Int
    public var shown: [String]
    public var repeated: [String]
    public var overcome: [String]

    public init(correct: Int, total: Int, shown: [String], repeated: [String], overcome: [String]) {
        self.correct = correct
        self.total = total
        self.shown = shown
        self.repeated = repeated
        self.overcome = overcome
    }
}

/// A student's note, with their name and history: the `individual` task, which runs only on the device.
public struct StudentNoteInput: Sendable {
    public var language: ClassLanguage
    public var studentName: String
    public var facts: NoteFacts

    public init(language: ClassLanguage, studentName: String, facts: NoteFacts) {
        self.language = language
        self.studentName = studentName
        self.facts = facts
    }
}

/// A misconception as the ticket describes it, without its id.
public struct MisconceptionText: Equatable, Sendable {
    public var name: String
    public var explanation: String
    public var hint: String

    public init(name: String, explanation: String, hint: String) {
        self.name = name
        self.explanation = explanation
        self.hint = hint
    }
}

public enum TemplateGroupKind: String, Sendable {
    case ready, misconception, closeLook = "close_look"
}

/// A note template for a group, with no names nor history: the output writes `{name}` where the name goes.
public struct NoteTemplateInput: Sendable {
    public var language: ClassLanguage
    public var groupKind: TemplateGroupKind
    public var misconception: MisconceptionText?
    /// How many questions the ticket has.
    public var total: Int

    public init(language: ClassLanguage, groupKind: TemplateGroupKind, misconception: MisconceptionText?, total: Int) {
        self.language = language
        self.groupKind = groupKind
        self.misconception = misconception
        self.total = total
    }
}

/// A group of the class message. `mistake`: its label names a mistake its students made (an `m:<id>` group), never
/// something they achieved.
public struct ClassMessageGroup: Sendable {
    public var label: String
    public var size: Int
    public var mistake: Bool

    public init(label: String, size: Int, mistake: Bool) {
        self.label = label
        self.size = size
        self.mistake = mistake
    }
}

/// The message for all the families: the topic, how many submitted out of how many, and each group with its size.
public struct ClassMessageInput: Sendable {
    public var language: ClassLanguage
    public var topic: String
    public var submitted: Int
    public var total: Int
    public var groups: [ClassMessageGroup]

    public init(language: ClassLanguage, topic: String, submitted: Int, total: Int, groups: [ClassMessageGroup]) {
        self.language = language
        self.topic = topic
        self.submitted = submitted
        self.total = total
        self.groups = groups
    }
}

public struct TextOutput: Equatable, Sendable {
    public var text: String

    public init(text: String) {
        self.text = text
    }
}

/// A reteach plan as the cloud wrote it: per group, a 10-minute activity and two exercises; and the draft of the next
/// ticket, or nil. iOS does not ask for plans (plan D14): it shows the one a `PlanDoc` holds.
public struct PlanReteachOutput: Equatable, Sendable {
    public struct Group: Equatable, Sendable {
        /// `ready`, `m:<id>` or `close_look`.
        public var key: String
        public var activity: String
        /// Always two: the parser refuses any other count.
        public var exercises: [String]

        public init(key: String, activity: String, exercises: [String]) {
            self.key = key
            self.activity = activity
            self.exercises = exercises
        }
    }

    /// The next ticket as the model wrote it (the reference's `GenerateTicketOutput`): its values are not checked.
    public struct TicketDraft: Equatable, Sendable {
        public struct Question: Equatable, Sendable {
            public var prompt: String
            /// Not checked against the answer types.
            public var type: String
            public var answer: String
            public var acceptEquivalentFractions: Bool

            public init(prompt: String, type: String, answer: String, acceptEquivalentFractions: Bool) {
                self.prompt = prompt
                self.type = type
                self.answer = answer
                self.acceptEquivalentFractions = acceptEquivalentFractions
            }
        }

        public struct ErrorEntry: Equatable, Sendable {
            /// The question's number, from 1.
            public var question: Int
            /// As the model wrote it, not normalized.
            public var answer: String
            public var misconceptionId: String

            public init(question: Int, answer: String, misconceptionId: String) {
                self.question = question
                self.answer = answer
                self.misconceptionId = misconceptionId
            }
        }

        public var questions: [Question]
        public var misconceptions: [Misconception]
        public var errorMap: [ErrorEntry]

        public init(questions: [Question], misconceptions: [Misconception], errorMap: [ErrorEntry]) {
            self.questions = questions
            self.misconceptions = misconceptions
            self.errorMap = errorMap
        }
    }

    public var groups: [Group]
    public var nextTicket: TicketDraft?

    public init(groups: [Group], nextTicket: TicketDraft?) {
        self.groups = groups
        self.nextTicket = nextTicket
    }
}

// MARK: - The tasks

/// Reads every box of the boxes view in one call. Its routes are the registry's, but iOS reads only in the cloud
/// (plan D5), so it conforms only to CloudTask.
public enum ReadBoxesViewTask: CloudTask {
    public static let id = TaskId.readBoxesView
    public static let privacy = PrivacyClass.imagenAnonima
    public static let allowedRoutes: [ModelRoute] = [.onDevice, .cloud]
    public static let system = readSystem
    public static func userText(_ input: ReadBoxesViewInput) -> String { readBoxesViewText(input) }
    public static func schema(_ input: ReadBoxesViewInput) -> JSONValue { readBoxesViewSchema(input) }
    public static func inputLanguages(_ input: ReadBoxesViewInput) -> [String] { languages(of: input.language) }

    public static func parseOutput(_ json: [String: JSONValue]) -> ReadBoxesViewOutput? {
        guard let entries = json["answers"]?.objectsValue else { return nil }
        var answers: [(box: Int, text: String)] = []
        for entry in entries {
            guard let box = entry["box"]?.integerValue, let text = entry["text"]?.stringValue else { return nil }
            answers.append((box: box, text: text))
        }
        return ReadBoxesViewOutput(answers: answers)
    }
}

/// A student's note, with their name: the `individual` task. It conforms only to OnDeviceTask, never to CloudTask
/// nor to PreferOnDeviceTask, so `runCloud(StudentNoteTask.self, …)` and `runPreferOnDevice(StudentNoteTask.self, …)`
/// do not compile. The runner checks the route at run time as well, for a task that got there some other way.
public enum StudentNoteTask: OnDeviceTask {
    public static let id = TaskId.studentNote
    public static let privacy = PrivacyClass.individual
    public static let allowedRoutes: [ModelRoute] = [.onDevice]
    public static let system = noteSystem
    public static func userText(_ input: StudentNoteInput) -> String { studentNoteText(input) }
    public static func schema(_ input: StudentNoteInput) -> JSONValue { textSchema }
    public static func inputLanguages(_ input: StudentNoteInput) -> [String] { languages(of: input.language) }
    public static func parseOutput(_ json: [String: JSONValue]) -> TextOutput? { parseCleanText(json, allowed: []) }
    public static func rejection(_ json: [String: JSONValue]) -> String? { cleanTextRejection(json, allowed: []) }
}

/// A group's note template, without names: the cloud writes it and the iPhone fills in each name.
public enum NoteTemplateTask: CloudTask {
    public static let id = TaskId.noteTemplate
    public static let privacy = PrivacyClass.textoAnonimo
    public static let allowedRoutes: [ModelRoute] = [.cloud]
    public static let system = templateSystem
    public static func userText(_ input: NoteTemplateInput) -> String { noteTemplateText(input) }
    public static func schema(_ input: NoteTemplateInput) -> JSONValue { textSchema }
    public static func inputLanguages(_ input: NoteTemplateInput) -> [String] { languages(of: input.language) }

    public static func parseOutput(_ json: [String: JSONValue]) -> TextOutput? {
        parseCleanText(json, allowed: ["{name}"])
    }

    public static func rejection(_ json: [String: JSONValue]) -> String? {
        cleanTextRejection(json, allowed: ["{name}"])
    }
}

/// The message for all the families of the class: the only hybrid task.
public enum ClassMessageTask: PreferOnDeviceTask {
    public static let id = TaskId.classMessage
    public static let privacy = PrivacyClass.textoAnonimo
    public static let allowedRoutes: [ModelRoute] = [.preferOnDevice]
    public static let system = messageSystem
    public static func userText(_ input: ClassMessageInput) -> String { classMessageText(input) }
    public static func schema(_ input: ClassMessageInput) -> JSONValue { textSchema }
    public static func inputLanguages(_ input: ClassMessageInput) -> [String] { languages(of: input.language) }
    public static func parseOutput(_ json: [String: JSONValue]) -> TextOutput? { parseCleanText(json, allowed: []) }
    public static func rejection(_ json: [String: JSONValue]) -> String? { cleanTextRejection(json, allowed: []) }
}

/// Only the parser of the reteach plan: iOS shows a plan, it never asks for one.
public enum PlanReteachTask {
    /// Only the shape: each group with its key, its activity and two exercises; the next ticket null, or with the
    /// shape of a written ticket.
    public static func parseOutput(_ json: [String: JSONValue]) -> PlanReteachOutput? {
        guard let entries = json["groups"]?.objectsValue else { return nil }
        var groups: [PlanReteachOutput.Group] = []
        for entry in entries {
            guard let key = entry["key"]?.stringValue, let activity = entry["activity"]?.stringValue,
                case .array(let items)? = entry["exercises"], items.count == 2
            else { return nil }
            let exercises = items.compactMap(\.stringValue)
            guard exercises.count == 2 else { return nil }
            groups.append(PlanReteachOutput.Group(key: key, activity: activity, exercises: exercises))
        }
        switch json["nextTicket"] {
        case .null?:
            return PlanReteachOutput(groups: groups, nextTicket: nil)
        case .object(let ticket)?:
            guard let draft = ticketDraft(ticket) else { return nil }
            return PlanReteachOutput(groups: groups, nextTicket: draft)
        default:
            return nil
        }
    }

    /// The reference's parseGenerateTicket: each array of objects with each field of its type, extra keys admitted.
    private static func ticketDraft(_ json: [String: JSONValue]) -> PlanReteachOutput.TicketDraft? {
        guard let questionEntries = json["questions"]?.objectsValue,
            let misconceptionEntries = json["misconceptions"]?.objectsValue,
            let errorEntries = json["errorMap"]?.objectsValue
        else { return nil }
        var questions: [PlanReteachOutput.TicketDraft.Question] = []
        for q in questionEntries {
            guard let prompt = q["prompt"]?.stringValue, let type = q["type"]?.stringValue,
                let answer = q["answer"]?.stringValue, let equivalent = q["acceptEquivalentFractions"]?.boolValue
            else { return nil }
            questions.append(.init(prompt: prompt, type: type, answer: answer, acceptEquivalentFractions: equivalent))
        }
        var misconceptions: [Misconception] = []
        for m in misconceptionEntries {
            guard let id = m["id"]?.stringValue, let name = m["name"]?.stringValue,
                let explanation = m["explanation"]?.stringValue, let hint = m["hint"]?.stringValue
            else { return nil }
            misconceptions.append(Misconception(id: id, name: name, explanation: explanation, hint: hint))
        }
        var errorMap: [PlanReteachOutput.TicketDraft.ErrorEntry] = []
        for e in errorEntries {
            guard let question = e["question"]?.integerValue, let answer = e["answer"]?.stringValue,
                let misconceptionId = e["misconceptionId"]?.stringValue
            else { return nil }
            errorMap.append(.init(question: question, answer: answer, misconceptionId: misconceptionId))
        }
        return PlanReteachOutput.TicketDraft(questions: questions, misconceptions: misconceptions, errorMap: errorMap)
    }
}
