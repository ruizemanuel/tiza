import Foundation

// Port of web/src/app/act/actInputs.ts: the inputs of the Act tasks that may go to the cloud. They carry groups,
// counts and the ticket's text: never a seat number, a name or a student's history (spec §8). The roster's names go to
// the runner as forbidden texts all the same. The `act` cases of web.json are the contract.

/// A group with a result: ready, the one of an error of the ticket, or to look at closely. Two keys are equal when
/// their raw values have the same code units, as GroupKey's.
public enum SettledKey: Hashable, Sendable {
    case ready, closeLook, misconception(String)

    /// The group of the diagnosis.
    var groupKey: GroupKey {
        switch self {
        case .ready: .ready
        case .closeLook: .closeLook
        case .misconception(let id): .misconception(id)
        }
    }

    /// "ready", "close_look" or "m:<id>".
    public var rawValue: String { groupKey.rawValue }

    public static func == (lhs: SettledKey, rhs: SettledKey) -> Bool {
        codeUnitEqual(lhs.rawValue, rhs.rawValue)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(Array(rawValue.utf16))
    }
}

/// The groups with a result, in the diagnosis's order: without those still to read or review nor those who did not
/// submit.
public func settledGroups(_ d: Diagnosis) -> [(key: SettledKey, seats: [Int])] {
    d.groups.compactMap { g in
        switch g.key {
        case .ready: (key: .ready, seats: g.seats)
        case .closeLook: (key: .closeLook, seats: g.seats)
        case .misconception(let id): (key: .misconception(id), seats: g.seats)
        case .toReview, .notSubmitted: nil
        }
    }
}

/// The misconception of an `m:<id>` group, without its id; nil in the others or if the ticket no longer has it.
private func misconceptionOf(_ ticket: TicketContent, _ key: SettledKey) -> MisconceptionText? {
    guard case .misconception(let id) = key, let m = ticket.misconceptions.first(where: { codeUnitEqual($0.id, id) })
    else { return nil }
    return MisconceptionText(name: m.name, explanation: m.explanation, hint: m.hint)
}

/// A group's note template: its kind, its misconception if it has one, and how many questions the ticket has.
public func noteTemplateInput(_ ticket: TicketContent, _ key: SettledKey) -> NoteTemplateInput {
    let kind: TemplateGroupKind =
        switch key {
        case .ready: .ready
        case .closeLook: .closeLook
        case .misconception: .misconception
        }
    return NoteTemplateInput(
        language: ticket.language, groupKind: kind, misconception: misconceptionOf(ticket, key),
        total: ticket.questions.count)
}

/// The name of a group with a result in the class's language, as the web's groupLabel with the class's language:
/// the misconception's own name in an `m:<id>` (its key if the ticket no longer has it), and the web's texts
/// `results.group.ready` and `results.group.close_look` for the others.
private func groupLabel(_ key: SettledKey, _ ticket: TicketContent) -> String {
    switch (key, ticket.language) {
    case (.ready, .en): "Ready to move on"
    case (.ready, .es): "Listos para avanzar"
    case (.closeLook, .en): "Take a closer look"
    case (.closeLook, .es): "Para mirar de cerca"
    case (.misconception(let id), _):
        ticket.misconceptions.first { codeUnitEqual($0.id, id) }?.name ?? key.rawValue
    }
}

/// The message for the families: the topic, how many submitted out of the `seatCount` of the class, and each group
/// with a result, with its name in the class's language (the message's), its size, and whether that name is a mistake
/// of its students (`mistake`, in the `m:<id>` groups): the model does not have to guess it from the name.
public func classMessageInput(_ ticket: TicketContent, _ d: Diagnosis, seatCount: Int) -> ClassMessageInput {
    ClassMessageInput(
        language: ticket.language, topic: ticket.topic, submitted: d.submitted.count, total: seatCount,
        groups: settledGroups(d).map { g in
            let mistake = if case .misconception = g.key { true } else { false }
            return ClassMessageGroup(label: groupLabel(g.key, ticket), size: g.seats.count, mistake: mistake)
        })
}
