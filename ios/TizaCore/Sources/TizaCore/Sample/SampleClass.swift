import Foundation

// The sample class of plan D10: the web's demo class and ticket (shared/vectors/demo.json, from web/src/demo/
// demoTicket.ts) as the documents the web's buildDemoSeed writes (web/src/demo/seedDemo.ts), under the fixed class id
// `sample` instead of the web's `demo`. The names are fictional.

public enum SampleClassError: Error, Equatable, Sendable {
    /// A key of `names` is not a seat number as the web writes it (digits without a leading zero, from 1).
    case badSeat(String)
}

/// The sample class: its id (always `sample`), the ticket id of its slips' QR codes, its name, grade and language, the
/// fictional names by seat, and the ticket's content.
public struct SampleClass: Sendable {
    public static let id = "sample"

    public let classId: String
    public let ticketId: String
    public let name: String
    public let grade: String
    public let language: ClassLanguage
    public let names: [Int: String]
    public let ticket: TicketContent

    /// The class and ticket of demo.json. Throws what JSONDecoder throws if the file does not hold up, or `badSeat`.
    public static func load(from json: Data) throws -> SampleClass {
        let file = try JSONDecoder().decode(DemoFile.self, from: json)
        var names: [Int: String] = [:]
        for (key, name) in file.class.names {
            guard let first = key.utf8.first, first != UInt8(ascii: "0"),
                key.utf8.allSatisfy({ (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }), let seat = Int(key)
            else { throw SampleClassError.badSeat(key) }
            names[seat] = name
        }
        let t = file.ticket
        return SampleClass(
            classId: id, ticketId: file.ticketId, name: file.class.name, grade: file.class.grade,
            language: file.class.language, names: names,
            ticket: TicketContent(
                topic: t.topic, grade: t.grade, language: t.language,
                questions: t.questions.map {
                    Question(
                        n: $0.n, prompt: $0.prompt, type: $0.type, key: $0.key,
                        acceptEquivalentFractions: $0.acceptEquivalentFractions)
                },
                misconceptions: t.misconceptions.map {
                    Misconception(id: $0.id, name: $0.name, explanation: $0.explanation, hint: $0.hint)
                },
                errorMap: t.errorMap.map {
                    ErrorMapEntry(question: $0.question, answer: $0.answer, misconceptionId: $0.misconceptionId)
                }))
    }

    /// The class, with every name sealed with `key` and bound to `classId`, created at `now` and marked as sample
    /// data (`demo: true`). Throws what `sealRoster` throws (a key that is not 32 bytes).
    public func classDoc(key: Data, now: Double) throws -> ClassDoc {
        ClassDoc(
            name: name, grade: grade, language: language, seatCount: names.count,
            roster: try sealRoster(key: key, classId: classId, roster: Roster(names: names)), createdAt: now,
            demo: true)
    }

    /// The ticket of the class: approved at `now`, written by hand (no `generatedBy`), layout `T1`, no student moved
    /// to another group, and marked as sample data (`demo: true`).
    public func ticketDoc(now: Double) -> TicketDoc {
        TicketDoc(
            content: ticket, classId: classId, status: .approved, layoutId: SlipLayout.t1.id, createdAt: now,
            approvedAt: now, generatedBy: nil, groupOverrides: [:], demo: true)
    }
}

/// demo.json as the web writes it.
private struct DemoFile: Decodable {
    struct Class: Decodable {
        let name: String
        let grade: String
        let language: ClassLanguage
        let names: [String: String]
    }

    struct Ticket: Decodable {
        struct Question: Decodable {
            let n: Int
            let prompt: String
            let type: AnswerType
            let key: String
            let acceptEquivalentFractions: Bool
        }

        struct Misconception: Decodable {
            let id: String
            let name: String
            let explanation: String
            let hint: String
        }

        struct ErrorMapEntry: Decodable {
            let question: Int
            let answer: String
            let misconceptionId: String
        }

        let topic: String
        let grade: String
        let language: ClassLanguage
        let questions: [Question]
        let misconceptions: [Misconception]
        let errorMap: [ErrorMapEntry]
    }

    let ticketId: String
    let `class`: Class
    let ticket: Ticket
}
