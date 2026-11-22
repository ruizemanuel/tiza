// Port of shared/src/diagnosis/diagnose.ts: the class's diagnosis, by code only. Every accepted value is compared with
// the answer key and with the ticket's error map, and every student lands in exactly one group. Strings compare by
// UTF-16 code units, as the reference does (see CodeUnits.swift).

/// An unforeseen answer assigned to an error: by the cloud (suggested) or by the teacher (confirmed).
public struct Classification: Equatable, Sendable {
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

/// The group a student lands in. Two keys are equal when their raw values have the same code units, like the
/// reference's `===`: two ids that are only canonically equivalent are two groups.
public enum GroupKey: Hashable, Sendable {
    case ready, toReview, closeLook, notSubmitted, misconception(String)

    private static let fixed: [GroupKey] = [.ready, .toReview, .closeLook, .notSubmitted]
    private static let misconceptionPrefix = "m:"

    /// "ready", "to_review", "close_look", "not_submitted" or "m:<id>"; nil for anything else.
    public init?(rawValue: String) {
        if let key = Self.fixed.first(where: { codeUnitEqual($0.rawValue, rawValue) }) {
            self = key
        } else if rawValue.utf16.starts(with: Self.misconceptionPrefix.utf16) {
            // The prefix is two ASCII scalars: dropping them keeps the id's scalars as they are.
            self = .misconception(String(Substring(rawValue.unicodeScalars.dropFirst(2))))
        } else {
            return nil
        }
    }

    public var rawValue: String {
        switch self {
        case .ready: "ready"
        case .toReview: "to_review"
        case .closeLook: "close_look"
        case .notSubmitted: "not_submitted"
        case .misconception(let id): Self.misconceptionPrefix + id
        }
    }

    public static func == (lhs: GroupKey, rhs: GroupKey) -> Bool {
        codeUnitEqual(lhs.rawValue, rhs.rawValue)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(Array(rawValue.utf16))
    }
}

public enum AnswerClass: Equatable, Sendable {
    case correct
    /// `suggested`: the error comes from a suggested classification, not from the map or a confirmed one.
    case misconception(id: String, suggested: Bool)
    /// The canonical, or a value that does not normalize to the type (a teacher's text) as written.
    case unclassified(String)
    case blank, illegible, unresolved
}

/// A student's slip: `boxes[i]` answers question i + 1.
public struct SlipResult: Sendable {
    public var seat: Int
    public var boxes: [BoxState]

    public init(seat: Int, boxes: [BoxState]) {
        self.seat = seat
        self.boxes = boxes
    }
}

/// `seats`: from the map or confirmed; `suggestedSeats`: suggested. Neither overrides the other.
public struct MisconceptionSeats: Equatable, Sendable {
    public var id: String
    public var seats: [Int]
    public var suggestedSeats: [Int]

    public init(id: String, seats: [Int], suggestedSeats: [Int]) {
        self.id = id
        self.seats = seats
        self.suggestedSeats = suggestedSeats
    }
}

public struct UnclassifiedAnswer: Equatable, Sendable {
    public var answer: String
    public var seats: [Int]

    public init(answer: String, seats: [Int]) {
        self.answer = answer
        self.seats = seats
    }
}

public struct QuestionDiagnosis: Equatable, Sendable {
    public var n: Int
    public var correct: [Int]
    public var blank: [Int]
    public var illegible: [Int]
    public var unresolved: [Int]
    /// Every misconception of the ticket, in its order.
    public var misconceptions: [MisconceptionSeats]
    /// One row per answer (equal code units), ordered by code units.
    public var unclassified: [UnclassifiedAnswer]

    public init(
        n: Int, correct: [Int], blank: [Int], illegible: [Int], unresolved: [Int],
        misconceptions: [MisconceptionSeats], unclassified: [UnclassifiedAnswer]
    ) {
        self.n = n
        self.correct = correct
        self.blank = blank
        self.illegible = illegible
        self.unresolved = unresolved
        self.misconceptions = misconceptions
        self.unclassified = unclassified
    }
}

public struct GroupSeats: Equatable, Sendable {
    public var key: GroupKey
    public var seats: [Int]

    public init(key: GroupKey, seats: [Int]) {
        self.key = key
        self.seats = seats
    }
}

public struct Diagnosis: Equatable, Sendable {
    public var submitted: [Int]
    public var missing: [Int]
    public var questions: [QuestionDiagnosis]
    /// Only the non-empty ones: ready, the m:<id> in the ticket's order, close_look, to_review, not_submitted.
    public var groups: [GroupSeats]
    /// The group of every seat in `submitted` and `missing`: the same as `groups` says.
    public var groupOf: [Int: GroupKey]

    public init(
        submitted: [Int], missing: [Int], questions: [QuestionDiagnosis], groups: [GroupSeats],
        groupOf: [Int: GroupKey]
    ) {
        self.submitted = submitted
        self.missing = missing
        self.questions = questions
        self.groups = groups
        self.groupOf = groupOf
    }
}

private extension AnswerClass {
    /// It shows the error `id`, suggested or not.
    func shows(_ id: String) -> Bool {
        guard case .misconception(let found, _) = self else { return false }
        return codeUnitEqual(found, id)
    }

    var isSuggested: Bool {
        guard case .misconception(_, true) = self else { return false }
        return true
    }
}

/// The class of a box's answer to a question, in this order: unresolved; illegible; blank; a value that does not
/// normalize to the type (a teacher's text) stays unclassified as written; the key; the first entry of that question's
/// map; the first confirmed; the first suggested; otherwise unclassified with the canonical. Every comparison is
/// `matchesKey` with the question's equivalence. An empty value without the blank mark (an odd document) counts as
/// blank. `errorMap`, `confirmed` and `suggested` must come without the ids that are not in the ticket: `diagnose`
/// filters them that way.
public func classifyAnswer(
    _ q: Question, _ box: BoxState, errorMap: [ErrorMapEntry], confirmed: [Classification],
    suggested: [Classification]
) -> AnswerClass {
    switch box.status {
    case .accepted, .blank, .arbitrated, .reviewed: break  // the states with an outcome
    case .pending, .disputed, .needsReview: return .unresolved
    }
    if box.illegible { return .illegible }
    if box.blank { return .blank }
    let value: String
    switch normalizeAnswer(q.type, box.value) {
    case .blank: return .blank
    case .invalid: return .unclassified(box.value ?? "")
    case .value(let canonical): value = canonical
    }

    let options = EquivalenceOptions(acceptEquivalentFractions: q.acceptEquivalentFractions)
    func matches(_ question: Int, _ answer: String) -> Bool {
        question == q.n && matchesKey(q.type, value, answer, options)
    }
    if matchesKey(q.type, value, q.key, options) { return .correct }
    if let firm = errorMap.first(where: { matches($0.question, $0.answer) })?.misconceptionId
        ?? confirmed.first(where: { matches($0.question, $0.answer) })?.misconceptionId
    {
        return .misconception(id: firm, suggested: false)
    }
    if let hinted = suggested.first(where: { matches($0.question, $0.answer) }) {
        return .misconception(id: hinted.misconceptionId, suggested: true)
    }
    return .unclassified(value)
}

/// The group rules for a student who handed in (D14 and spec §6.6); the first one wins.
private func groupFor(_ answers: [AnswerClass], _ ids: [String]) -> GroupKey {
    if answers.contains(.unresolved) { return .toReview }
    if answers.allSatisfy({ $0 == .correct }) { return .ready }
    let empty = answers.filter { $0 == .blank || $0 == .illegible }.count
    if 2 * empty >= answers.count { return .closeLook }
    // The error shown in the most questions; on a tie, the one earlier in the ticket.
    var best: String?
    var bestCount = 0
    for id in ids {
        let count = answers.filter { $0.shows(id) }.count
        if count > bestCount { (best, bestCount) = (id, count) }
    }
    return best.map(GroupKey.misconception) ?? .closeLook
}

/// A move is valid when it goes to ready, close_look or m:<id> with an id of the ticket.
private func validOverride(_ key: GroupKey, _ ids: [String]) -> GroupKey? {
    switch key {
    case .ready, .closeLook: key
    case .misconception(let id): codeUnitContains(ids, id) ? key : nil
    case .toReview, .notSubmitted: nil
    }
}

private func questionDiagnosis(
    _ q: Question, _ answers: [(seat: Int, answer: AnswerClass)], _ ids: [String]
) -> QuestionDiagnosis {
    func seats(where test: (AnswerClass) -> Bool) -> [Int] {
        answers.filter { test($0.answer) }.map(\.seat)
    }
    var unclassified: [UnclassifiedAnswer] = []
    var rowOf: [[UInt16]: Int] = [:]
    for (seat, answer) in answers {
        guard case .unclassified(let text) = answer else { continue }
        let units = Array(text.utf16)
        if let row = rowOf[units] {
            unclassified[row].seats.append(seat)
        } else {
            rowOf[units] = unclassified.count
            unclassified.append(UnclassifiedAnswer(answer: text, seats: [seat]))
        }
    }
    unclassified.sort { codeUnitLess($0.answer, $1.answer) }
    return QuestionDiagnosis(
        n: q.n,
        correct: seats { $0 == .correct },
        blank: seats { $0 == .blank },
        illegible: seats { $0 == .illegible },
        unresolved: seats { $0 == .unresolved },
        misconceptions: ids.map { id in
            MisconceptionSeats(
                id: id, seats: seats { $0.shows(id) && !$0.isSuggested },
                suggestedSeats: seats { $0.shows(id) && $0.isSuggested })
        },
        unclassified: unclassified)
}

/// The diagnosis of a ticket. It does not validate the ticket (`parseTicketContent` did when it was approved) and it
/// never fails on an odd document: a slip with fewer boxes than questions has the missing ones unresolved, extra ones
/// are ignored; if two slips of the same student arrive, the first one counts; a slip of a seat that is not in `seats`
/// counts as handed in; map entries and classifications with an id that is not in the ticket are ignored, and so are
/// invalid moves. Every list of seats is in ascending order.
public func diagnose(
    _ ticket: TicketContent, seats: [Int], slips: [SlipResult], confirmed: [Classification],
    suggested: [Classification], overrides: [Int: GroupKey]
) -> Diagnosis {
    var ids: [String] = []
    for m in ticket.misconceptions where !codeUnitContains(ids, m.id) { ids.append(m.id) }
    let errorMap = ticket.errorMap.filter { codeUnitContains(ids, $0.misconceptionId) }
    let firm = confirmed.filter { codeUnitContains(ids, $0.misconceptionId) }
    let hinted = suggested.filter { codeUnitContains(ids, $0.misconceptionId) }

    var slipOf: [Int: SlipResult] = [:]
    for slip in slips where slipOf[slip.seat] == nil { slipOf[slip.seat] = slip }
    let submitted = slipOf.keys.sorted()
    let missing = Set(seats).subtracting(submitted).sorted()

    let classes = submitted.map { seat -> (seat: Int, answers: [AnswerClass]) in
        let boxes = slipOf[seat]?.boxes ?? []
        let answers = ticket.questions.indices.map { i -> AnswerClass in
            i < boxes.count
                ? classifyAnswer(ticket.questions[i], boxes[i], errorMap: errorMap, confirmed: firm, suggested: hinted)
                : .unresolved
        }
        return (seat, answers)
    }
    let questions = ticket.questions.indices.map { i in
        questionDiagnosis(ticket.questions[i], classes.map { (seat: $0.seat, answer: $0.answers[i]) }, ids)
    }

    var groupOf: [Int: GroupKey] = [:]
    for seat in missing { groupOf[seat] = .notSubmitted }
    for (seat, answers) in classes {
        groupOf[seat] = overrides[seat].flatMap { validOverride($0, ids) } ?? groupFor(answers, ids)
    }
    let order: [GroupKey] = [.ready] + ids.map(GroupKey.misconception) + [.closeLook, .toReview, .notSubmitted]
    let everyone = (submitted + missing).sorted()  // the two never share a seat
    let groups = order
        .map { key in GroupSeats(key: key, seats: everyone.filter { groupOf[$0] == key }) }
        .filter { !$0.seats.isEmpty }

    return Diagnosis(submitted: submitted, missing: missing, questions: questions, groups: groups, groupOf: groupOf)
}
