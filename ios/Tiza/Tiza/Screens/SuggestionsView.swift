import SwiftUI
import TizaCore

/// The unforeseen answers (spec §6.6, plan D14), as the web's Suggestions without what iOS does not do: iOS never
/// classifies. Each pending suggestion shows its question, its answer, the error the cloud proposes and its real
/// source, and the teacher confirms or rejects it (ruling R14a). With unclassified answers that the computer could still
/// send (no suggestion covers them, and they contain no name of the roster opened on this iPhone, ruling R14b), it says
/// to classify them on the computer. With neither, the section does not show.
struct SuggestionsView: View {
    let ticketId: String
    let ticket: TicketDoc
    let results: TicketResults

    @Environment(Session.self) private var session

    var body: some View {
        let pending = results.suggestions.filter { $0.doc.status == .suggested }
        // The names stay on this iPhone: they only leave answers out of the count.
        let names = session.roster.names(for: ticket.classId).map { Array($0.values) } ?? []
        let unsent = answersToClassify(
            ticket.content, diagnosis: results.diagnosis, suggestions: results.suggestions.map(\.doc), names: names)
        if unsent > 0 || !pending.isEmpty {
            Section {
                Text(tr("results.suggestions.lead.ios"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
                if unsent > 0 {
                    Text(tr("results.classify.computer.ios"))
                        .foregroundStyle(Theme.ink)
                }
                ForEach(pending, id: \.id) { entry in
                    SuggestionCard(ticketId: ticketId, ticket: ticket, id: entry.id, suggestion: entry.doc)
                }
            } header: {
                Text(tr("results.suggestions.title"))
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .textCase(nil)
            }
        }
    }
}

/// A pending suggestion, as the web's SuggestionCard without "Change to". Confirming one for an error of the ticket
/// marks it confirmed. Confirming a new error first adds it at the end of the ticket's errors (`addMisconception`, in a
/// transaction that needs the connection) and then confirms the suggestion with the new id; a ticket that already has
/// `maxMisconceptions` says so and offers no confirmation. Rejecting leaves the answer unclassified, and it is not sent
/// again.
private struct SuggestionCard: View {
    let ticketId: String
    let ticket: TicketDoc
    let id: String
    let suggestion: SuggestionDoc

    @Environment(Session.self) private var session
    @State private var busy = false
    @State private var failure: Failure?

    private enum Failure {
        case offline, save
    }

    var body: some View {
        let s = suggestion
        let existing = s.misconceptionId.flatMap { id in
            ticket.content.misconceptions.first { $0.id.utf16.elementsEqual(id.utf16) }
        }
        let fresh = existing == nil ? s.newMisconception : nil
        let full = ticket.content.misconceptions.count >= maxMisconceptions
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: "\(tr("results.question", s.question)) · \(s.answer)")
                .font(.headline)
                .foregroundStyle(Theme.ink)
            if let existing {
                Text(tr("results.suggestion.existing", existing.name)).foregroundStyle(Theme.ink)
            }
            if let fresh {
                Text(tr("results.suggestion.new", fresh.name)).foregroundStyle(Theme.ink)
                Text(fresh.explanation).font(.subheadline).foregroundStyle(Theme.slate)
            }
            HStack(spacing: 8) {
                Tag(text: tr("results.suggested"), tone: .pending)
                SuggestionBadge(suggestions: [s])
            }
            if fresh != nil && full {
                // The web's text asks to choose one of the ticket's errors; the iPhone has no picker (plan D14).
                Text(tr("results.suggestion.full.ios", maxMisconceptions))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
            }
            HStack(spacing: 10) {
                if existing != nil || (fresh != nil && !full) {
                    Button(tr("results.suggestion.confirm")) { confirm(existing: existing, fresh: fresh) }
                        .buttonStyle(PrimaryButtonStyle())
                }
                Button(tr("results.suggestion.reject")) { reject() }
                    .buttonStyle(OutlineButtonStyle())
            }
            .disabled(busy)
            if let failure {
                Banner(
                    tone: .error,
                    text: tr(failure == .offline ? "results.suggestion.offline" : "results.suggestion.saveError")
                ) { self.failure = nil }
            }
        }
        .padding(.vertical, 6)
    }

    private func confirm(existing: Misconception?, fresh: NewMisconception?) {
        guard let repo = session.repo else { return }
        failure = nil
        if existing != nil {
            repo.setSuggestionStatus(id, .confirmed)
            return
        }
        guard let fresh else { return }
        busy = true
        let online = session.online
        Task {
            defer { busy = false }
            do {
                let added = try await repo.addMisconception(ticketId: ticketId, fresh, online: online)
                repo.setSuggestionStatus(id, .confirmed, misconceptionId: added)
            } catch is FirestoreRepo.NeedsConnectionError {
                failure = .offline
            } catch {
                failure = .save
            }
        }
    }

    private func reject() {
        failure = nil
        session.repo?.setSuggestionStatus(id, .rejected)
    }
}
