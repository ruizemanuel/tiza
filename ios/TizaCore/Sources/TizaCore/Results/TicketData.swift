// Port of web/src/reading/ticketSlips.ts and of the pure parts of the web's results: buildTicketData
// (web/src/app/results/useTicketData.ts), the rows of a question (rowsOf and suggestionOf, web/src/app/pages/
// Results.tsx) and the answers the computer can still send to classify (buildClassifyInput,
// web/src/app/results/classifyInput.ts). Strings compare by UTF-16 code units, as the web does.

/// A slip of the ticket with the readings of its current capture and the state of each box.
public struct TicketSlip: Sendable {
    public var id: String
    public var doc: SlipDoc
    /// Box i is question i + 1.
    public var types: [AnswerType]
    /// Only the current capture's.
    public var readings: [BoxReading]
    public var states: [BoxState]

    public init(id: String, doc: SlipDoc, types: [AnswerType], readings: [BoxReading], states: [BoxState]) {
        self.id = id
        self.doc = doc
        self.types = types
        self.readings = readings
        self.states = states
    }
}

/// The states of the slips from the documents alone: the readings of each one's current capture and `displayStates`
/// with the saved `exhaustedBoxes`, so every device sees the same, whatever its recipe.
public func ticketSlips(
    _ ticket: TicketDoc, slips: [(id: String, doc: SlipDoc)], batches: [ReadingBatchDoc], policy: ConsensusPolicy
) -> [TicketSlip] {
    slips.map { entry in
        let q = queueSlip(id: entry.id, slip: entry.doc, ticket: ticket, batches: batches)
        return TicketSlip(
            id: entry.id, doc: entry.doc, types: q.types, readings: q.readings,
            states: displayStates(entry.doc, readings: q.readings, types: q.types, policy: policy))
    }
}

/// What the results of a ticket show, without the images.
public struct TicketResults: Sendable {
    /// In the order they came (by seat), with their current capture's readings and their states.
    public var slips: [TicketSlip]
    public var diagnosis: Diagnosis
    /// With their ids, to change their status.
    public var suggestions: [(id: String, doc: SuggestionDoc)]

    public init(slips: [TicketSlip], diagnosis: Diagnosis, suggestions: [(id: String, doc: SuggestionDoc)]) {
        self.slips = slips
        self.diagnosis = diagnosis
        self.suggestions = suggestions
    }

    /// The slip of the seat; as in diagnose, if two came, the first one.
    public func slip(seat: Int) -> TicketSlip? {
        slips.first { $0.doc.seat == seat }
    }
}

/// The suggestions in `status` that point to an error of the ticket; one of a new error has no id yet.
private func classifications(_ suggestions: [(id: String, doc: SuggestionDoc)], _ status: SuggestionStatus)
    -> [Classification]
{
    suggestions.compactMap { entry in
        let s = entry.doc
        guard s.status == status, let id = s.misconceptionId else { return nil }
        return Classification(question: s.question, answer: s.answer, misconceptionId: id)
    }
}

/// The results from the documents, reading nothing: the states from `ticketSlips` and the diagnosis from `diagnose`,
/// with the seats from 1 to `seatCount` (none if it is not at least 1), the ticket's moves, the confirmed suggestions
/// as confirmed and the suggested ones with an error id as suggested. Rejected ones and unconfirmed new errors do not
/// count.
public func buildTicketResults(
    ticket: TicketDoc, seatCount: Int, slips: [(id: String, doc: SlipDoc)], batches: [ReadingBatchDoc],
    suggestions: [(id: String, doc: SuggestionDoc)], policy: ConsensusPolicy
) -> TicketResults {
    let resolved = ticketSlips(ticket, slips: slips, batches: batches, policy: policy)
    let diagnosis = diagnose(
        ticket.content, seats: seatCount >= 1 ? Array(1...seatCount) : [],
        slips: resolved.map { SlipResult(seat: $0.doc.seat, boxes: $0.states) },
        confirmed: classifications(suggestions, .confirmed), suggested: classifications(suggestions, .suggested),
        overrides: ticket.groupOverrides)
    return TicketResults(slips: resolved, diagnosis: diagnosis, suggestions: suggestions)
}

// MARK: - The rows of a question

/// A row of a question in the results: its seats, ascending, and which of them a suggested error put there.
public struct ResultRow: Sendable {
    public enum Kind: Sendable {
        case correct
        case misconception(id: String)
        case unclassified, blank, illegible
        /// Disputed or to review: the review shows it.
        case unresolved
        /// Pending: it still waits for its readings; the review shows it only in the manual entry.
        case waiting
    }

    public var kind: Kind
    /// In an error's row, the answers that show it, without repeats, in seat order.
    public var answers: [String]
    public var seats: [Int]
    /// Seat → the suggestion that put it in this error.
    public var suggested: [Int: SuggestionDoc]

    public init(kind: Kind, answers: [String], seats: [Int], suggested: [Int: SuggestionDoc]) {
        self.kind = kind
        self.answers = answers
        self.seats = seats
        self.suggested = suggested
    }

    /// The web's key: correct, m:<id>, unclassified, blank, illegible, unresolved or waiting.
    public var key: String {
        switch kind {
        case .correct: "correct"
        case .misconception(let id): GroupKey.misconception(id).rawValue
        case .unclassified: "unclassified"
        case .blank: "blank"
        case .illegible: "illegible"
        case .unresolved: "unresolved"
        case .waiting: "waiting"
        }
    }
}

/// The suggestion that put a value of the question in the error `id`: as classifyAnswer, the first suggested one of
/// that question, with that error, whose answer matches the value with the question's equivalence.
private func suggestion(
    _ q: Question, _ id: String, _ value: String?, _ suggestions: [(id: String, doc: SuggestionDoc)]
) -> SuggestionDoc? {
    guard case .value(let canonical) = normalizeAnswer(q.type, value) else { return nil }
    let options = EquivalenceOptions(acceptEquivalentFractions: q.acceptEquivalentFractions)
    return suggestions.first { entry in
        let s = entry.doc
        return s.status == .suggested && s.question == q.n && s.misconceptionId.map { codeUnitEqual($0, id) } == true
            && matchesKey(q.type, canonical, s.answer, options)
    }?.doc
}

/// Every row of a question, in order: correct, each error of the ticket, unclassified, blank, illegible, still to
/// review and waiting for a reading. An error's seats are the ones of the map or confirmed plus the suggested ones,
/// which diagnose never repeats. What diagnose leaves unresolved splits by the box's state: a `pending` still waits for
/// its readings; the rest (disputed, to review) is still to review.
public func resultRows(_ q: Question, results: TicketResults) -> [ResultRow] {
    let qd = results.diagnosis.questions.first { $0.n == q.n }
    let i = q.n - 1
    func state(_ seat: Int) -> BoxState? {
        guard let states = results.slip(seat: seat)?.states, states.indices.contains(i) else { return nil }
        return states[i]
    }
    func fixed(_ kind: ResultRow.Kind, _ seats: [Int]) -> ResultRow {
        ResultRow(kind: kind, answers: [], seats: seats, suggested: [:])
    }
    let errors = (qd?.misconceptions ?? []).map { m -> ResultRow in
        let seats = (m.seats + m.suggestedSeats).sorted()
        var answers: [String] = []
        for seat in seats {
            if let value = state(seat)?.value, !codeUnitContains(answers, value) { answers.append(value) }
        }
        var suggested: [Int: SuggestionDoc] = [:]
        for seat in m.suggestedSeats {
            suggested[seat] = suggestion(q, m.id, state(seat)?.value, results.suggestions)
        }
        return ResultRow(kind: .misconception(id: m.id), answers: answers, seats: seats, suggested: suggested)
    }
    let unresolved = qd?.unresolved ?? []
    let waiting = unresolved.filter { state($0)?.status == .pending }
    return [fixed(.correct, qd?.correct ?? [])] + errors + [
        fixed(.unclassified, (qd?.unclassified ?? []).flatMap(\.seats).sorted()),
        fixed(.blank, qd?.blank ?? []),
        fixed(.illegible, qd?.illegible ?? []),
        fixed(.unresolved, unresolved.filter { !waiting.contains($0) }),
        fixed(.waiting, waiting),
    ]
}

// MARK: - The unforeseen answers

/// How many unclassified answers the computer could still send to classify, as the web's buildClassifyInput and
/// withoutNames count them: per question, the ones that normalize to a value of the type (a teacher's text such as
/// "3 cm" is never classified) and have no suggestion in any state, an answer that matches another (with the
/// question's equivalence) counting once; then without the ones that contain a name of `names` (`forbiddenMatcher`,
/// the rule the runner refuses a call with), which stay unclassified. `names`: the roster opened on this iPhone, or
/// none, as a web without the class key. iOS never classifies (plan D14): with some left, it says to classify on the
/// computer.
public func answersToClassify(_ ticket: TicketContent, diagnosis: Diagnosis, suggestions: [SuggestionDoc], names: [String])
    -> Int
{
    let named = forbiddenMatcher(names)
    return ticket.questions.reduce(0) { count, q in
        let options = EquivalenceOptions(acceptEquivalentFractions: q.acceptEquivalentFractions)
        let taken = suggestions.filter { $0.question == q.n }.map(\.answer)
        var answers: [String] = []
        for u in diagnosis.questions.first(where: { $0.n == q.n })?.unclassified ?? [] {
            guard case .value = normalizeAnswer(q.type, u.answer) else { continue }
            if (taken + answers).contains(where: { matchesKey(q.type, u.answer, $0, options) }) { continue }
            answers.append(u.answer)
        }
        return count + answers.filter { !named($0) }.count
    }
}

// MARK: - A new error confirmed into the ticket

/// Errors per ticket, at most: the web's MAX_MISCONCEPTIONS (web/src/data/codec.ts).
public let maxMisconceptions = 8

/// Why a new error cannot be added to the ticket.
public enum NewMisconceptionError: Error, Equatable {
    /// The ticket already has `maxMisconceptions`.
    case full
    /// The ticket does not exist, or does not read.
    case noTicket
}

/// Port of the web's withNewMisconception (web/src/data/codec.ts): the new error goes at the end with the id `m<k>`,
/// the least k ≥ 1 not in use (ids compared by code units). Throws `full` if the ticket already has the cap.
public func withNewMisconception(_ misconceptions: [Misconception], _ m: NewMisconception)
    throws(NewMisconceptionError) -> (id: String, misconceptions: [Misconception])
{
    guard misconceptions.count < maxMisconceptions else { throw NewMisconceptionError.full }
    let used = misconceptions.map(\.id)
    var k = 1
    while codeUnitContains(used, "m\(k)") { k += 1 }
    let id = "m\(k)"
    return (id, misconceptions + [Misconception(id: id, name: m.name, explanation: m.explanation, hint: m.hint)])
}

/// The step of the web's addMisconception transaction: from the ticket as the server has it (`nil` if it does not
/// exist), the new error's id and the fields to update, only `misconceptions`, as `data()` writes them. Throws
/// `noTicket` for a ticket that does not exist or does not read, and `full` at the cap.
public func newMisconceptionUpdate(_ ticketData: [String: Any]?, _ m: NewMisconception)
    throws(NewMisconceptionError) -> (id: String, fields: [String: Any])
{
    guard let ticket = ticketData.flatMap(TicketDoc.init(data:)) else { throw NewMisconceptionError.noTicket }
    let added = try withNewMisconception(ticket.content.misconceptions, m)
    return (added.id, ["misconceptions": added.misconceptions.map(misconceptionData)])
}

// MARK: - The updates of the results

extension SuggestionDoc {
    /// The fields of the web's setSuggestionStatus: `status`, and `misconceptionId` only when one is given.
    public static func statusUpdate(_ status: SuggestionStatus, misconceptionId: String? = nil) -> [String: Any] {
        var fields: [String: Any] = ["status": status.rawValue]
        if let misconceptionId { fields["misconceptionId"] = misconceptionId }
        return fields
    }
}

extension TicketDoc {
    /// The web's setGroupOverride: the field path `groupOverrides.<seat>` (the seat as text, as `data()` writes it) and
    /// the group's raw value, or nil to delete the move and give the student back their automatic group.
    public static func groupOverrideUpdate(seat: Int, group: GroupKey?) -> (path: [String], value: String?) {
        (["groupOverrides", String(seat)], group?.rawValue)
    }
}
