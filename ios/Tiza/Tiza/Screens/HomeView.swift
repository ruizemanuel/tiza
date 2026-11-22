import FirebaseFirestore
import Observation
import SwiftUI
import TizaCore

/// Home: the teacher's classes and, in each, its tickets, newest first. iOS does not create classes or tickets
/// (plan D14), so a draft shows dimmed and says to finish it on the computer.
struct HomeView: View {
    @Environment(Session.self) private var session
    @State private var model = HomeModel()

    var body: some View {
        NavigationStack {
            List {
                switch model.classes {
                case .loading:
                    Text(tr("common.loading")).foregroundStyle(Theme.slate)
                case .failed:
                    Text(tr("home.classes.loadError")).foregroundStyle(Theme.slate)
                case .ready(let classes) where classes.isEmpty:
                    Text(tr("home.classes.empty.ios")).foregroundStyle(Theme.slate)
                case .ready(let classes):
                    ForEach(classes, id: \.id) { entry in
                        Section {
                            tickets(model.tickets[entry.id] ?? .loading)
                        } header: {
                            classHeader(entry.doc)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.paper)
            .navigationTitle(tr("home.title"))
        }
        .onChange(of: session.repo?.uid, initial: true) {
            model.start(session.repo)
        }
    }

    private func classHeader(_ c: ClassDoc) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(c.name)
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.ink)
            Text(verbatim: "\(tr("class.grade", c.grade)) · \(studentCount(c.seatCount))")
                .font(.subheadline)
                .foregroundStyle(Theme.slate)
        }
        .textCase(nil)
        .padding(.top, 8)
    }

    @ViewBuilder private func tickets(_ state: HomeModel.Tickets) -> some View {
        switch state {
        case .loading:
            Text(tr("common.loading")).foregroundStyle(Theme.slate)
        case .failed:
            Text(tr("class.tickets.loadError")).foregroundStyle(Theme.slate)
        case .ready(let tickets) where tickets.isEmpty:
            Text(tr("class.tickets.empty")).foregroundStyle(Theme.slate)
        case .ready(let tickets):
            ForEach(tickets, id: \.id) { entry in
                ticketRow(entry.doc)
            }
        }
    }

    private func ticketRow(_ t: TicketDoc) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(t.content.topic)
                .foregroundStyle(Theme.ink)
            if t.status == .draft {
                Text(tr("home.ticket.draft"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
            }
        }
        .opacity(t.status == .draft ? 0.55 : 1)
        .frame(minHeight: Theme.target, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func studentCount(_ n: Int) -> String {
        tr(n == 1 ? "class.students.one" : "class.students.other", n)
    }
}

/// The listeners of Home: the classes and, per class, its tickets, for the signed-in user.
@MainActor @Observable final class HomeModel {
    enum Classes {
        case loading, failed
        case ready(FirestoreRepo.Entries<ClassDoc>)
    }

    enum Tickets {
        case loading, failed
        case ready(FirestoreRepo.Entries<TicketDoc>)
    }

    private(set) var classes: Classes = .loading
    private(set) var tickets: [String: Tickets] = [:]

    @ObservationIgnored private var repo: FirestoreRepo?
    @ObservationIgnored private var classListener: (any ListenerRegistration)?
    @ObservationIgnored private var ticketListeners: [String: any ListenerRegistration] = [:]

    /// Listens for `repo`'s user, dropping what the previous one had; nil stops.
    func start(_ repo: FirestoreRepo?) {
        stop()
        self.repo = repo
        guard let repo else { return }
        let uid = repo.uid
        classListener = repo.subscribeClasses(
            { [weak self] list in Task { @MainActor in self?.classesArrived(list, uid: uid) } },
            onError: { [weak self] in Task { @MainActor in self?.classesFailed(uid: uid) } })
    }

    isolated deinit {
        removeListeners()
    }

    private func stop() {
        removeListeners()
        classes = .loading
        tickets = [:]
        repo = nil
    }

    private func removeListeners() {
        classListener?.remove()
        classListener = nil
        for listener in ticketListeners.values { listener.remove() }
        ticketListeners = [:]
    }

    private func classesArrived(_ list: FirestoreRepo.Entries<ClassDoc>, uid: String) {
        guard let repo, repo.uid == uid else { return }
        classes = .ready(list)
        let ids = Set(list.map(\.id))
        for (classId, listener) in ticketListeners where !ids.contains(classId) {
            listener.remove()
            ticketListeners[classId] = nil
            tickets[classId] = nil
        }
        for classId in ids where ticketListeners[classId] == nil {
            ticketListeners[classId] = repo.subscribeTickets(
                classId: classId,
                { [weak self] list in Task { @MainActor in self?.ticketsArrived(list, classId: classId, uid: uid) } },
                onError: { [weak self] in Task { @MainActor in self?.ticketsFailed(classId: classId, uid: uid) } })
        }
    }

    private func classesFailed(uid: String) {
        guard repo?.uid == uid else { return }
        classes = .failed
    }

    private func ticketsArrived(_ list: FirestoreRepo.Entries<TicketDoc>, classId: String, uid: String) {
        guard repo?.uid == uid, ticketListeners[classId] != nil else { return }
        tickets[classId] = .ready(list)
    }

    private func ticketsFailed(classId: String, uid: String) {
        guard repo?.uid == uid, ticketListeners[classId] != nil else { return }
        tickets[classId] = .failed
    }
}
