import Foundation
import Testing
@testable import TizaCore

// diagnosis.json and the matchesKey section of contracts.json are the contract with the TypeScript reference in
// `shared/src/diagnosis/diagnose.ts` and `shared/src/answers/normalize.ts`. Every failure names its case.

// MARK: - JSON shapes

private struct QuestionJSON: Decodable {
    let n: Int
    let prompt: String
    let type: AnswerType
    let key: String
    let acceptEquivalentFractions: Bool

    var question: Question {
        Question(n: n, prompt: prompt, type: type, key: key, acceptEquivalentFractions: acceptEquivalentFractions)
    }
}

private struct MisconceptionJSON: Decodable {
    let id: String
    let name: String
    let explanation: String
    let hint: String

    var misconception: Misconception { Misconception(id: id, name: name, explanation: explanation, hint: hint) }
}

/// An error map entry and a classification have the same fields.
private struct AnswerToMisconceptionJSON: Decodable {
    let question: Int
    let answer: String
    let misconceptionId: String

    var entry: ErrorMapEntry { ErrorMapEntry(question: question, answer: answer, misconceptionId: misconceptionId) }
    var classification: Classification {
        Classification(question: question, answer: answer, misconceptionId: misconceptionId)
    }
}

private struct TicketJSON: Decodable {
    let topic: String
    let grade: String
    let language: ClassLanguage
    let questions: [QuestionJSON]
    let misconceptions: [MisconceptionJSON]
    let errorMap: [AnswerToMisconceptionJSON]

    var content: TicketContent {
        TicketContent(
            topic: topic, grade: grade, language: language, questions: questions.map(\.question),
            misconceptions: misconceptions.map(\.misconception), errorMap: errorMap.map(\.entry))
    }
}

/// Only the fields the diagnosis reads, as in shared/test/diagnose.test.ts.
private struct BoxJSON: Decodable {
    let status: String
    let value: String?
    let blank: Bool
    let illegible: Bool

    func box(_ name: String) throws -> BoxState {
        BoxState(
            status: try #require(BoxStatus(rawValue: status), "\(name): status \(status)"), value: value, blank: blank,
            illegible: illegible)
    }
}

private struct SlipJSON: Decodable {
    let seat: Int
    let boxes: [BoxJSON]
}

private struct DiagnosisVector: Decodable {
    struct Expect: Decodable {
        struct MisconceptionSeatsJSON: Decodable {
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
            let misconceptions: [MisconceptionSeatsJSON]
            let unclassified: [UnclassifiedJSON]
        }
        struct GroupJSON: Decodable {
            let key: String
            let seats: [Int]
        }
        let submitted: [Int]
        let missing: [Int]
        let questions: [QuestionDiagnosisJSON]
        let groups: [GroupJSON]
    }
    let name: String
    let ticket: TicketJSON
    let seats: [Int]
    let slips: [SlipJSON]
    let confirmed: [AnswerToMisconceptionJSON]
    let suggested: [AnswerToMisconceptionJSON]
    /// Seat numbers as JSON object keys.
    let overrides: [String: String]
    let expect: Expect

    func slipResults() throws -> [SlipResult] {
        try slips.map { slip in SlipResult(seat: slip.seat, boxes: try slip.boxes.map { try $0.box(name) }) }
    }

    /// A key that is not a GroupKey is dropped: the reference ignores it as an invalid move, so the result is the same.
    func moves() throws -> [Int: GroupKey] {
        var moves: [Int: GroupKey] = [:]
        for (seat, key) in overrides {
            moves[try #require(Int(seat), "\(name): override seat \(seat)")] = GroupKey(rawValue: key)
        }
        return moves
    }

    /// The vectors leave `groupOf` out: it says the same as `groups`, for every student and no one else.
    func expected() throws -> Diagnosis {
        let groups = try expect.groups.map {
            GroupSeats(key: try #require(GroupKey(rawValue: $0.key), "\(name): group \($0.key)"), seats: $0.seats)
        }
        var groupOf: [Int: GroupKey] = [:]
        for group in groups {
            for seat in group.seats { groupOf[seat] = group.key }
        }
        let questions = expect.questions.map { q in
            QuestionDiagnosis(
                n: q.n, correct: q.correct, blank: q.blank, illegible: q.illegible, unresolved: q.unresolved,
                misconceptions: q.misconceptions.map {
                    MisconceptionSeats(id: $0.id, seats: $0.seats, suggestedSeats: $0.suggestedSeats)
                },
                unclassified: q.unclassified.map { UnclassifiedAnswer(answer: $0.answer, seats: $0.seats) })
        }
        return Diagnosis(
            submitted: expect.submitted, missing: expect.missing, questions: questions, groups: groups,
            groupOf: groupOf)
    }
}

private struct MatchesKeyVector: Decodable {
    let name: String
    let type: AnswerType
    let value: String
    let key: String
    let acceptEquivalentFractions: Bool
    let expect: Bool
}

private struct ContractVectors: Decodable {
    let matchesKey: [MatchesKeyVector]
}

/// Every field, with every string scalar by scalar: `String ==` in Swift accepts canonical equivalence.
private func summary(_ d: Diagnosis) -> String {
    var lines = ["submitted=\(d.submitted) missing=\(d.missing)"]
    for q in d.questions {
        lines.append(
            "q\(q.n) correct=\(q.correct) blank=\(q.blank) illegible=\(q.illegible) unresolved=\(q.unresolved)")
        for m in q.misconceptions {
            lines.append("  \(escapedScalars(m.id)) seats=\(m.seats) suggested=\(m.suggestedSeats)")
        }
        for u in q.unclassified { lines.append("  unclassified \(escapedScalars(u.answer)) seats=\(u.seats)") }
    }
    for g in d.groups { lines.append("group \(escapedScalars(g.key.rawValue)) \(g.seats)") }
    let groupOf = d.groupOf.sorted { $0.key < $1.key }.map { "\($0.key)=\(escapedScalars($0.value.rawValue))" }
    lines.append("groupOf " + groupOf.joined(separator: " "))
    return lines.joined(separator: "\n")
}

private func accepted(_ value: String) -> BoxState {
    BoxState(status: .accepted, value: value)
}

/// What a teacher typed, kept as written when it does not normalize.
private func reviewed(_ value: String) -> BoxState {
    BoxState(status: .reviewed, value: value, resolvedBy: .teacher)
}

@Suite struct DiagnosisVectorTests {
    @Test func diagnoseMatchesSharedVectors() throws {
        let vectors: [DiagnosisVector] = try decodeVectors("diagnosis")
        #expect(vectors.count >= 24)
        for v in vectors {
            let got = diagnose(
                v.ticket.content, seats: v.seats, slips: try v.slipResults(),
                confirmed: v.confirmed.map(\.classification), suggested: v.suggested.map(\.classification),
                overrides: try v.moves())
            let expected = try v.expected()
            #expect(got == expected, "\(v.name)")
            #expect(summary(got) == summary(expected), "\(v.name), scalar by scalar")
        }
    }

    @Test func matchesKeyMatchesContracts() throws {
        let cases = try decodeVectors("contracts", as: ContractVectors.self).matchesKey
        #expect(cases.count >= 14)
        for c in cases {
            let options = EquivalenceOptions(acceptEquivalentFractions: c.acceptEquivalentFractions)
            #expect(matchesKey(c.type, c.value, c.key, options) == c.expect, "\(c.name)")
        }

        // The reference's `value === key` compares UTF-16 code units: canonically equivalent is not the same.
        let options = EquivalenceOptions(acceptEquivalentFractions: true)
        #expect(!matchesKey(.word, "\u{E9}", "e\u{301}", options))
        #expect(matchesKey(.word, "e\u{301}", "e\u{301}", options))
        // Only a fraction has equivalents, whatever the flag says.
        #expect(!matchesKey(.integer, "2", "02", options))
        #expect(matchesKey(.fraction, "2", "02", options))
    }

    @Test func unclassifiedKeepsCodeUnitOrder() throws {
        let ticket = try #require(try decodeVectors("diagnosis", as: [DiagnosisVector].self).first).ticket.content
        let slips = [
            SlipResult(seat: 1, boxes: [reviewed("no s\u{E9}"), accepted("1/2")]),
            SlipResult(seat: 2, boxes: [reviewed("no se\u{301}"), accepted("1/2")]),
            SlipResult(seat: 3, boxes: [reviewed("no s\u{E9}"), accepted("1/2")]),
        ]
        let d = diagnose(ticket, seats: [1, 2, 3], slips: slips, confirmed: [], suggested: [], overrides: [:])
        let unclassified = try #require(d.questions.first).unclassified
        // Two rows, as on the web: grouped by code units and ordered by them (0x65 before 0xE9), not by Swift's `<`.
        #expect(unclassified.map { escapedScalars($0.answer) } == ["no se\u{301}", "no s\u{E9}"].map(escapedScalars))
        #expect(unclassified.map(\.seats) == [[2], [1, 3]])
    }

    @Test func groupKeyRawValues() {
        let keys: [(String, GroupKey)] = [
            ("ready", .ready), ("to_review", .toReview), ("close_look", .closeLook), ("not_submitted", .notSubmitted),
            ("m:m1", .misconception("m1")), ("m:", .misconception("")), ("m:\u{301}x", .misconception("\u{301}x")),
        ]
        for (raw, key) in keys {
            #expect(GroupKey(rawValue: raw) == key, "\(escapedScalars(raw))")
            #expect(escapedScalars(key.rawValue) == escapedScalars(raw), "\(escapedScalars(raw))")
        }
        for raw in ["", "Ready", "M:m1", "m", "m1", "not submitted"] {
            #expect(GroupKey(rawValue: raw) == nil, "\(raw)")
        }
        // Like the reference's `===`: two ids that are canonically equivalent are two keys.
        #expect(GroupKey.misconception("\u{E9}") != .misconception("e\u{301}"))
        #expect(Set([GroupKey.misconception("\u{E9}"), .misconception("e\u{301}")]).count == 2)
    }

    @Test func misconceptionIdsCompareByCodeUnits() throws {
        var ticket = try #require(try decodeVectors("diagnosis", as: [DiagnosisVector].self).first).ticket.content
        ticket.misconceptions[0].id = "\u{E9}"
        ticket.misconceptions[1].id = "e\u{301}"
        ticket.errorMap = [
            ErrorMapEntry(question: 1, answer: "2/5", misconceptionId: "\u{E9}"),
            ErrorMapEntry(question: 1, answer: "10/12", misconceptionId: "e\u{301}"),
        ]
        let slips = [
            SlipResult(seat: 1, boxes: [accepted("2/5"), accepted("1/2")]),
            SlipResult(seat: 2, boxes: [accepted("10/12"), accepted("1/2")]),
        ]
        let d = diagnose(ticket, seats: [1, 2], slips: slips, confirmed: [], suggested: [], overrides: [:])
        let first = try #require(d.questions.first)
        #expect(first.misconceptions.map { escapedScalars($0.id) } == ["\u{E9}", "e\u{301}"].map(escapedScalars))
        #expect(first.misconceptions.map(\.seats) == [[1], [2]])
        #expect(d.groups.map { escapedScalars($0.key.rawValue) } == ["m:\u{E9}", "m:e\u{301}"].map(escapedScalars))
        #expect(d.groups.map(\.seats) == [[1], [2]])
        #expect(d.groupOf == [1: .misconception("\u{E9}"), 2: .misconception("e\u{301}")])
    }
}
