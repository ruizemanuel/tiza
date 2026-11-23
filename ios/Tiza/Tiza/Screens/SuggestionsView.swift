import SwiftUI
import TizaCore

/// The unforeseen answers (spec §6.6, plan D14), as the web's Suggestions without what iOS does not do: iOS never
/// classifies and never adds an error to the ticket. Each pending suggestion shows its question, its answer, the error
/// the cloud proposes and its real source; one for an error of the ticket can be confirmed, and any can be rejected
/// (the answer stays unclassified and is not sent again). A new error is confirmed on the computer, which adds it to
/// the ticket. With unclassified answers that no suggestion covers yet, it says to classify them on the computer.
/// With neither, the section does not show.
struct SuggestionsView: View {
    let ticket: TicketDoc
    let results: TicketResults

    @Environment(Session.self) private var session

    var body: some View {
        let pending = results.suggestions.filter { $0.doc.status == .suggested }
        let unsent = answersToClassify(ticket.content, diagnosis: results.diagnosis, suggestions: results.suggestions.map(\.doc))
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
                    card(entry.id, entry.doc)
                }
            } header: {
                Text(tr("results.suggestions.title"))
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .textCase(nil)
            }
        }
    }

    private func card(_ id: String, _ s: SuggestionDoc) -> some View {
        let existing = s.misconceptionId.flatMap { id in
            ticket.content.misconceptions.first { $0.id.utf16.elementsEqual(id.utf16) }
        }
        let fresh = existing == nil ? s.newMisconception : nil
        return VStack(alignment: .leading, spacing: 8) {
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
            if fresh != nil {
                Text(tr("results.suggestion.newOnComputer.ios"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
            }
            HStack(spacing: 10) {
                if existing != nil {
                    Button(tr("results.suggestion.confirm")) { session.repo?.setSuggestionStatus(id, .confirmed) }
                        .buttonStyle(PrimaryButtonStyle())
                }
                Button(tr("results.suggestion.reject")) { session.repo?.setSuggestionStatus(id, .rejected) }
                    .buttonStyle(OutlineButtonStyle())
            }
        }
        .padding(.vertical, 6)
    }
}
