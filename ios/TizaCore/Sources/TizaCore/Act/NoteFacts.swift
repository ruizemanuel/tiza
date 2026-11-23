import Foundation

// Port of web/src/app/act/noteFacts.ts: what a student's note says, from this ticket and the earlier tickets of the
// class. The `act.noteFacts` cases of web.json are the contract. Ids compare by UTF-16 code units, as the web's Set does.

/// A ticket with its diagnosis.
public struct TicketDiagnosis: Sendable {
    public var ticket: TicketContent
    public var diagnosis: Diagnosis

    public init(ticket: TicketContent, diagnosis: Diagnosis) {
        self.ticket = ticket
        self.diagnosis = diagnosis
    }
}

/// To compare names of misconceptions between tickets: trimmed, with the accents composed one way only, without case.
/// As code units, which is how the web's Set compares the folded names.
private func folded(_ name: String) -> [UInt16] {
    Array(jsTrimmed(name).precomposedStringWithCanonicalMapping.lowercased().utf16)
}

/// The names of the misconceptions `seat` showed on the ticket, once each and in the ticket's order: those of the map
/// or confirmed and the suggested ones, as the diagnosis counts them to make the groups.
private func shownIn(_ entry: TicketDiagnosis, seat: Int) -> [String] {
    var ids: Set<[UInt16]> = []
    for q in entry.diagnosis.questions {
        for m in q.misconceptions where m.seats.contains(seat) || m.suggestedSeats.contains(seat) {
            ids.insert(Array(m.id.utf16))
        }
    }
    return entry.ticket.misconceptions.filter { ids.contains(Array($0.id.utf16)) }.map(\.name)
}

/// What the note of `seat` says (spec §6.7): `correct` and `total` come from the current ticket; `shown`, the
/// misconceptions it showed now; `repeated`, those of `shown` that the same seat showed on some earlier ticket of the
/// class; `overcome`, those it showed before, that the current ticket also has and that it did not show now. Names
/// compare without case, and come out as the current ticket writes them.
public func noteFacts(_ current: TicketDiagnosis, previous: [TicketDiagnosis], seat: Int) -> NoteFacts {
    let correct = current.diagnosis.questions.filter { $0.correct.contains(seat) }.count
    let shown = shownIn(current, seat: seat)
    let before = Set(previous.flatMap { shownIn($0, seat: seat) }.map(folded))
    let now = Set(shown.map(folded))
    return NoteFacts(
        correct: correct, total: current.ticket.questions.count, shown: shown,
        repeated: shown.filter { before.contains(folded($0)) },
        overcome: current.ticket.misconceptions.map(\.name).filter {
            before.contains(folded($0)) && !now.contains(folded($0))
        })
}
