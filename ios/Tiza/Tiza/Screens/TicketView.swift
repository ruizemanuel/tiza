import FirebaseFirestore
import Observation
import SwiftUI
import TizaCore

/// The page of a ticket, as the ticket pages of the web (web/src/app/pages/TicketLayout.tsx): its heading (topic,
/// class, grade, status) and the sections Capture, Read, Review, Results and Act, each opening its own screen once the
/// ticket is approved.
struct TicketView: View {
    let ticketId: String

    @Environment(Session.self) private var session
    @State private var model = TicketModel()

    var body: some View {
        Group {
            switch model.ticket {
            case .loading:
                message(tr("common.loading"))
            case .failed:
                message(tr("ticket.loadError"))
            case .ready(nil):
                message(tr("ticket.notFound"))
            case .ready(let ticket?):
                sections(ticket)
            }
        }
        .background(Theme.paper)
        .navigationTitle(model.ticket.doc?.content.topic ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: session.repo?.uid, initial: true) {
            model.start(session.repo, ticketId: ticketId)
        }
    }

    private func message(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Theme.slate)
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func sections(_ ticket: TicketDoc) -> some View {
        List {
            Section {
                heading(ticket)
            }
            Section {
                if ticket.status == .approved {
                    NavigationLink {
                        CaptureView(ticketId: ticketId, ticket: ticket)
                    } label: {
                        linkText(tr("capture.open.ios"))
                    }
                } else {
                    Text(tr("home.ticket.draft")).foregroundStyle(Theme.slate)
                }
            } header: {
                sectionTitle(tr("ticket.page.capture"))
            }
            Section {
                if ticket.status == .approved {
                    NavigationLink {
                        ReadView(ticketId: ticketId, ticket: ticket)
                    } label: {
                        linkText(tr("read.open.ios"))
                    }
                } else {
                    Text(tr("home.ticket.draft")).foregroundStyle(Theme.slate)
                }
            } header: {
                sectionTitle(tr("ticket.page.read"))
            }
            Section {
                if ticket.status == .approved {
                    NavigationLink {
                        ReviewView(ticketId: ticketId, manual: false)
                    } label: {
                        linkText(tr("review.open.ios"))
                    }
                } else {
                    Text(tr("home.ticket.draft")).foregroundStyle(Theme.slate)
                }
            } header: {
                sectionTitle(tr("ticket.page.review"))
            }
            Section {
                if ticket.status == .approved {
                    NavigationLink {
                        ResultsView(ticketId: ticketId)
                    } label: {
                        linkText(tr("results.open.ios"))
                    }
                } else {
                    Text(tr("home.ticket.draft")).foregroundStyle(Theme.slate)
                }
            } header: {
                sectionTitle(tr("ticket.page.results"))
            }
            Section {
                if ticket.status == .approved {
                    NavigationLink {
                        ActView(ticketId: ticketId)
                    } label: {
                        linkText(tr("act.open.ios"))
                    }
                } else {
                    Text(tr("home.ticket.draft")).foregroundStyle(Theme.slate)
                }
            } header: {
                sectionTitle(tr("ticket.page.act"))
            }
        }
        .scrollContentBackground(.hidden)
    }

    private func linkText(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Theme.ink)
            .frame(minHeight: Theme.target, alignment: .leading)
    }

    private func heading(_ ticket: TicketDoc) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(ticket.content.topic)
                .font(.title2.weight(.semibold))
                .foregroundStyle(Theme.ink)
            if let c = session.roster.classes[ticket.classId] {
                Text(c.name)
                    .foregroundStyle(Theme.ink)
            }
            Text(verbatim: "\(tr("ticket.grade", ticket.content.grade)) · \(status(ticket.status))")
                .font(.subheadline)
                .foregroundStyle(Theme.slate)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private func status(_ s: TicketStatus) -> String {
        switch s {
        case .approved: tr("ticket.status.approved")
        case .draft: tr("ticket.status.draft")
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(.headline)
            .foregroundStyle(Theme.ink)
            .textCase(nil)
    }
}

/// The ticket screen in Home's navigation.
struct TicketRoute: Hashable {
    let ticketId: String
}

/// The listener of the ticket screen, for the signed-in user.
@MainActor @Observable final class TicketModel {
    enum Ticket {
        case loading, failed
        /// nil: it does not exist or does not decode.
        case ready(TicketDoc?)

        var doc: TicketDoc? {
            if case .ready(let doc) = self { doc } else { nil }
        }
    }

    private(set) var ticket: Ticket = .loading

    @ObservationIgnored private var uid: String?
    @ObservationIgnored private var listener: (any ListenerRegistration)?

    func start(_ repo: FirestoreRepo?, ticketId: String) {
        listener?.remove()
        listener = nil
        ticket = .loading
        uid = repo?.uid
        guard let repo else { return }
        let uid = repo.uid
        listener = repo.subscribeTicket(
            ticketId,
            { [weak self] doc in Task { @MainActor in self?.arrived(.ready(doc), uid: uid) } },
            onError: { [weak self] in Task { @MainActor in self?.arrived(.failed, uid: uid) } })
    }

    isolated deinit {
        listener?.remove()
    }

    private func arrived(_ t: Ticket, uid: String) {
        guard self.uid == uid else { return }
        ticket = t
    }
}
