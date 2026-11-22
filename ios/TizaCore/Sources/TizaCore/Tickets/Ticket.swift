// Port of the ticket content in shared/src/tickets/types.ts.

/// The class's language: the ticket's, and the one generated content comes out in.
public enum ClassLanguage: String, Sendable, Codable {
    case es, en
}

public struct Question: Equatable, Sendable {
    /// From 1 to k, in order.
    public var n: Int
    public var prompt: String
    public var type: AnswerType
    /// Canonical of `type`.
    public var key: String
    public var acceptEquivalentFractions: Bool

    public init(n: Int, prompt: String, type: AnswerType, key: String, acceptEquivalentFractions: Bool) {
        self.n = n
        self.prompt = prompt
        self.type = type
        self.key = key
        self.acceptEquivalentFractions = acceptEquivalentFractions
    }
}

/// A conceptual error. Its order in the ticket is its priority.
public struct Misconception: Equatable, Sendable {
    public var id: String
    public var name: String
    public var explanation: String
    public var hint: String

    public init(id: String, name: String, explanation: String, hint: String) {
        self.id = id
        self.name = name
        self.explanation = explanation
        self.hint = hint
    }
}

/// A foreseeable wrong answer that gives an error away.
public struct ErrorMapEntry: Equatable, Sendable {
    /// The question's `n`.
    public var question: Int
    /// Canonical of the question's type.
    public var answer: String
    public var misconceptionId: String

    public init(question: Int, answer: String, misconceptionId: String) {
        self.question = question
        self.answer = answer
        self.misconceptionId = misconceptionId
    }
}

public struct TicketContent: Equatable, Sendable {
    public var topic: String
    public var grade: String
    public var language: ClassLanguage
    public var questions: [Question]
    public var misconceptions: [Misconception]
    public var errorMap: [ErrorMapEntry]

    public init(
        topic: String, grade: String, language: ClassLanguage, questions: [Question], misconceptions: [Misconception],
        errorMap: [ErrorMapEntry]
    ) {
        self.topic = topic
        self.grade = grade
        self.language = language
        self.questions = questions
        self.misconceptions = misconceptions
        self.errorMap = errorMap
    }
}
