import SwiftUI
import TizaCore

/// "For tomorrow" (spec §6.6), as the web's Groups: each group of the diagnosis with its size and its students (the
/// name only with the roster open on this iPhone; otherwise the number). Tapping a student who handed in lets the
/// teacher move them to "Ready to move on", "Take a closer look" or an error of the ticket, the moves diagnose takes,
/// or give them back their automatic group (`groupOverrides`, through `setGroupOverride`). The write does not wait for
/// the server; the ticket's listener brings the new groups.
struct GroupsView: View {
    let ticketId: String
    let ticket: TicketDoc
    let diagnosis: Diagnosis

    @Environment(Session.self) private var session
    /// The student being moved.
    @State private var moving: Int?
    /// What the last move did.
    @State private var done: String?

    var body: some View {
        Section {
            ForEach(diagnosis.groups, id: \.key) { group in
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "\(groupLabel(group.key, ticket)) (\(group.seats.count))")
                        .font(.headline.monospacedDigit())
                        .foregroundStyle(Theme.ink)
                        .padding(.top, 4)
                    ForEach(group.seats, id: \.self) { seat in
                        student(seat)
                    }
                }
                .confirmationDialog(
                    tr("results.move.title"), isPresented: dialogShown(for: group.seats), titleVisibility: .visible,
                    presenting: moving
                ) { seat in
                    ForEach(targets, id: \.self) { key in
                        Button(groupLabel(key, ticket)) { move(seat, to: key) }
                    }
                    Button(tr("results.move.auto")) { move(seat, to: nil) }
                    Button(tr("common.cancel"), role: .cancel) {}
                } message: { seat in
                    Text(session.roster.displayName(classId: ticket.classId, seat: seat))
                }
            }
            if let done {
                Text(done)
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
                    .accessibilityAddTraits(.updatesFrequently)
            }
        } header: {
            Text(tr("results.groups.title"))
                .font(.headline)
                .foregroundStyle(Theme.ink)
                .textCase(nil)
        }
    }

    /// The move dialog of a group's row: shown while one of its students is being moved.
    private func dialogShown(for seats: [Int]) -> Binding<Bool> {
        Binding(get: { moving.map(seats.contains) ?? false }, set: { if !$0 { moving = nil } })
    }

    /// The moves diagnose takes: ready, an error of the ticket, or a closer look.
    private var targets: [GroupKey] {
        [.ready] + ticket.content.misconceptions.map { .misconception($0.id) } + [.closeLook]
    }

    @ViewBuilder private func student(_ seat: Int) -> some View {
        let label = HStack(spacing: 8) {
            Text(session.roster.displayName(classId: ticket.classId, seat: seat))
                .foregroundStyle(Theme.ink)
            if moved(seat) {
                Tag(text: tr("results.groups.moved"), tone: .pending)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: Theme.target)
        if diagnosis.submitted.contains(seat) {
            Button {
                moving = seat
            } label: {
                label
                    .overlay(alignment: .trailing) {
                        Image(systemName: "arrow.left.arrow.right")
                            .font(.footnote)
                            .foregroundStyle(Theme.slate)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityHint(tr("results.move.title"))
        } else {
            label
        }
    }

    /// Whether the teacher moved this student and the move holds (diagnose ignores the ones that do not).
    private func moved(_ seat: Int) -> Bool {
        guard let override = ticket.groupOverrides[seat] else { return false }
        return override == diagnosis.groupOf[seat]
    }

    private func move(_ seat: Int, to group: GroupKey?) {
        guard let repo = session.repo else { return }
        repo.setGroupOverride(ticketId: ticketId, seat: seat, group: group)
        let who = tr("roster.seat", seat)
        done = group.map { tr("results.move.done", who, groupLabel($0, ticket)) } ?? tr("results.move.undone", who)
    }
}
