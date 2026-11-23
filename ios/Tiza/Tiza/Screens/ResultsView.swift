import FirebaseFirestore
import Observation
import SwiftUI
import TizaCore

/// The results of a ticket, as the web's (web/src/app/pages/Results.tsx, spec §6.6): "Fractions · Grade 5 · 5.º B ·
/// submitted 34 of 36", then each question with its prompt and its rows (correct, each error of the ticket with the
/// answers that show it, unclassified, blank, illegible, still to review, waiting for a reading), each with its count.
/// Tapping a count opens the grid of the crops behind it, where tapping a crop opens the review of that box (evidence
/// one tap away). Below: the unforeseen answers, the groups for tomorrow, the reteach plan if there is one, and the
/// transparency panel. Everything comes from the documents alone (TizaCore's buildTicketResults), so every device
/// sees the same.
struct ResultsView: View {
    let ticketId: String

    @Environment(Session.self) private var session
    @State private var model = TicketDataModel()
    @State private var plan = PlanModel()
    /// The row whose evidence is open.
    @State private var open: OpenRow?

    var body: some View {
        Group {
            switch model.feeds {
            case .loading:
                message(tr("common.loading"))
            case .failed:
                message(tr("results.loadError"))
            case .ready(let docs):
                if let ticket = docs.ticket {
                    // Without the class there is no class size: as the web, the results cannot be shown.
                    if let classDoc = session.roster.classes[ticket.classId] {
                        content(ticket, classDoc, docs)
                    } else {
                        message(tr("results.loadError"))
                    }
                } else {
                    message(tr("ticket.notFound"))
                }
            }
        }
        .background(Theme.paper)
        .navigationTitle(tr("ticket.page.results"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .navigationDestination(item: $open) { row in
            EvidenceGridView(model: model, ticketId: ticketId, question: row.question, rowKey: row.key)
        }
        .onChange(of: session.repo?.uid, initial: true) {
            model.start(session.repo, ticketId: ticketId, suggestions: true)
            plan.start(session.repo, ticketId: ticketId)
        }
    }

    private func message(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Theme.slate)
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func content(_ ticket: TicketDoc, _ classDoc: ClassDoc, _ docs: TicketDataModel.Docs) -> some View {
        let results = model.results(ticket, seatCount: classDoc.seatCount, policy: session.policy)
        let counts = transparencyCounts(
            results.slips.flatMap(\.states), batches: docs.batches, logs: results.slips.map { storedAttempts($0.doc).log })
        return List {
            Section {
                Text(
                    tr(
                        "results.header", ticket.content.topic, ticket.content.grade, classDoc.name,
                        results.diagnosis.submitted.count, classDoc.seatCount)
                )
                .font(.headline.monospacedDigit())
                .foregroundStyle(Theme.ink)
            }
            ForEach(ticket.content.questions, id: \.n) { q in
                questionSection(q, ticket: ticket, results: results)
            }
            SuggestionsView(ticketId: ticketId, ticket: ticket, results: results)
            GroupsView(ticketId: ticketId, ticket: ticket, diagnosis: results.diagnosis)
            PlanView(ticket: ticket, plan: plan.plan)
            TransparencySection(counts: counts)
        }
        .scrollContentBackground(.hidden)
    }

    /// A question: its prompt and its rows. Correct always shows; the others only with someone in them.
    private func questionSection(_ q: Question, ticket: TicketDoc, results: TicketResults) -> some View {
        let rows = resultRows(q, results: results).filter {
            if case .correct = $0.kind { return true }
            return !$0.seats.isEmpty
        }
        return Section {
            Text(q.prompt)
                .foregroundStyle(Theme.ink)
            ForEach(rows, id: \.key) { row in
                rowView(row, question: q, ticket: ticket)
            }
        } header: {
            sectionTitle(tr("results.question", q.n))
        }
    }

    private func rowView(_ row: ResultRow, question q: Question, ticket: TicketDoc) -> some View {
        let label = rowLabel(row, ticket)
        let count = row.seats.count
        let some = row.suggested.count
        return HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(row.answers.isEmpty ? label : "\(label) (\(row.answers.joined(separator: ", ")))")
                    .foregroundStyle(Theme.ink)
                if some > 0 {
                    Tag(text: some == count ? tr("results.suggested") : tr("results.suggestedSome", some), tone: .pending)
                    // In seat order, as the web's map: the badge names the models in that order.
                    SuggestionBadge(suggestions: row.suggested.keys.sorted().compactMap { row.suggested[$0] })
                }
            }
            Spacer(minLength: 8)
            if count > 0 {
                Button {
                    open = OpenRow(question: q, key: row.key)
                } label: {
                    Text(verbatim: "\(count)")
                        .font(.title3.weight(.bold).monospacedDigit())
                        .foregroundStyle(Theme.chalk)
                        .frame(minWidth: Theme.target, minHeight: Theme.target)
                        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.chalk, lineWidth: 1.5))
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(tr("results.evidence.open", label, count))
            } else {
                Text(verbatim: "0")
                    .font(.title3.weight(.bold).monospacedDigit())
                    .foregroundStyle(Theme.slate)
                    .frame(minWidth: Theme.target, minHeight: Theme.target)
            }
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(.headline)
            .foregroundStyle(Theme.ink)
            .textCase(nil)
    }
}

/// The evidence a results row opens: the question and the row's key.
struct OpenRow: Hashable {
    let question: Question
    let key: String

    static func == (a: OpenRow, b: OpenRow) -> Bool {
        a.question.n == b.question.n && a.key.utf16.elementsEqual(b.key.utf16)
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(question.n)
        hasher.combine(Array(key.utf16))
    }
}

/// The label of a results row: the error's name, or the web's text for the others.
func rowLabel(_ row: ResultRow, _ ticket: TicketDoc) -> String {
    switch row.kind {
    case .correct: tr("results.row.correct")
    case .misconception(let id): misconceptionName(id, ticket)
    case .unclassified: tr("results.row.unclassified")
    case .blank: tr("results.row.blank")
    case .illegible: tr("results.row.illegible")
    case .unresolved: tr("results.row.unresolved")
    case .waiting: tr("results.row.waiting")
    }
}

/// The name of an error of the ticket; its id if the ticket no longer has it.
func misconceptionName(_ id: String, _ ticket: TicketDoc) -> String {
    ticket.content.misconceptions.first { $0.id.utf16.elementsEqual(id.utf16) }?.name ?? id
}

/// The name of a group, as the web's groupLabel: the error's in an `m:<id>`, the web's text for the others.
func groupLabel(_ key: GroupKey, _ ticket: TicketDoc) -> String {
    switch key {
    case .ready: tr("results.group.ready")
    case .closeLook: tr("results.group.close_look")
    case .toReview: tr("results.group.to_review")
    case .notSubmitted: tr("results.group.not_submitted")
    case .misconception(let id): misconceptionName(id, ticket)
    }
}

/// A small label, as the web's tags: chalk on its soft tone, or ink on slate (`pending`).
struct Tag: View {
    enum Tone { case chalk, pending }

    let text: String
    var tone: Tone = .chalk

    var body: some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(tone == .chalk ? Theme.chalk : Theme.ink)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(tone == .chalk ? Theme.chalkSoft : Theme.slateSoft, in: RoundedRectangle(cornerRadius: Theme.radius))
    }
}

/// The transparency panel, folded at first (spec §9), as the web's TransparencyPanel: how the boxes were settled and
/// how many reading calls went to each route, with the source labels of the rest of the app. Only counts: no
/// accuracy. "Recorded reading" does not exist on iOS, so its calls are not shown.
private struct TransparencySection: View {
    let counts: TransparencyCounts
    @State private var expanded = false

    var body: some View {
        Section {
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 6) {
                    heading(tr("results.transparency.boxes"))
                    row(tr("results.transparency.consensus"), counts.consensus)
                    row(tr("results.transparency.arbitrated"), counts.arbitrated)
                    row(tr("results.transparency.reviewed"), counts.reviewed)
                    row(tr("results.transparency.toReview"), counts.toReview)
                    row(tr("results.row.waiting"), counts.pending)
                    heading(tr("results.transparency.calls")).padding(.top, 8)
                    row(tr("source.ON_DEVICE"), counts.calls.onDevice)
                    row(tr("source.IN_CLOUD"), counts.calls.inCloud)
                    row(tr("results.transparency.failed"), counts.calls.failed)
                }
                .padding(.vertical, 4)
            } label: {
                Text(tr("results.transparency.title"))
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .frame(minHeight: Theme.target, alignment: .leading)
            }
            .tint(Theme.chalk)
        }
    }

    private func heading(_ text: String) -> some View {
        Text(text)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.slate)
    }

    private func row(_ label: String, _ n: Int) -> some View {
        HStack {
            Text(label).foregroundStyle(Theme.ink)
            Spacer()
            Text(verbatim: "\(n)")
                .font(.body.monospacedDigit())
                .foregroundStyle(Theme.ink)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The listeners of the review and the results of a ticket, for the signed-in user, as the web's useTicketFeeds and
/// useTicketResults: the ticket, its slips, its reading batches of every capture and, for the results, its
/// suggestions; ready once all of them have answered. Apart, the images of the slips a screen follows (`follow`),
/// which never hold the rest up.
@MainActor @Observable final class TicketDataModel {
    struct Docs {
        /// nil: the ticket does not exist or does not decode.
        let ticket: TicketDoc?
        /// By seat.
        let slips: [(id: String, doc: SlipDoc)]
        let batches: [ReadingBatchDoc]
        let suggestions: [(id: String, doc: SuggestionDoc)]
    }

    enum Feeds {
        case loading, failed
        case ready(Docs)
    }

    private(set) var feeds: Feeds = .loading
    /// By slip id. What was read stays when the followed slips change, so the crop on screen does not blink; only
    /// the images of a slip's current capture are shown (TizaCore's reviewItem).
    private(set) var images: [String: SlipImagesDoc] = [:]

    @ObservationIgnored private var repo: FirestoreRepo?
    @ObservationIgnored private var listeners: [any ListenerRegistration] = []
    @ObservationIgnored private var imageListeners: [String: any ListenerRegistration] = [:]
    @ObservationIgnored private var ticket: TicketDoc??
    @ObservationIgnored private var slips: [(id: String, doc: SlipDoc)]?
    @ObservationIgnored private var batches: [ReadingBatchDoc]?
    @ObservationIgnored private var suggestions: [(id: String, doc: SuggestionDoc)]?

    func start(_ repo: FirestoreRepo?, ticketId: String, suggestions withSuggestions: Bool) {
        stop()
        feeds = .loading
        images = [:]
        ticket = nil
        slips = nil
        batches = nil
        suggestions = withSuggestions ? nil : []
        self.repo = repo
        guard let repo else { return }
        let uid = repo.uid
        let failed: @Sendable () -> Void = { [weak self] in Task { @MainActor in self?.failed(uid: uid) } }
        listeners.append(
            repo.subscribeTicket(
                ticketId, { [weak self] doc in Task { @MainActor in self?.arrived(uid: uid) { $0.ticket = .some(doc) } } },
                onError: failed))
        listeners.append(
            repo.subscribeSlips(
                ticketId: ticketId,
                { [weak self] entries in
                    let slips = entries.map { (id: $0.id, doc: $0.doc) }
                    Task { @MainActor in self?.arrived(uid: uid) { $0.slips = slips } }
                }, onError: failed))
        listeners.append(
            repo.subscribeReadings(
                ticketId: ticketId,
                { [weak self] batches in Task { @MainActor in self?.arrived(uid: uid) { $0.batches = batches } } },
                onError: failed))
        if withSuggestions {
            listeners.append(
                repo.subscribeSuggestions(
                    ticketId: ticketId,
                    { [weak self] list in Task { @MainActor in self?.arrived(uid: uid) { $0.suggestions = list } } },
                    onError: failed))
        }
    }

    /// Listens to the images of exactly these slips; the listeners of the others are removed.
    func follow(images slipIds: Set<String>) {
        guard let repo else { return }
        for (id, listener) in imageListeners where !slipIds.contains(id) {
            listener.remove()
            imageListeners[id] = nil
        }
        let uid = repo.uid
        for id in slipIds where imageListeners[id] == nil {
            imageListeners[id] = repo.subscribeSlipImages(id) { [weak self] doc in
                Task { @MainActor in self?.imageArrived(id, doc, uid: uid) }
            }
        }
    }

    /// The results of the documents read, for the ticket as it is now.
    func results(_ ticket: TicketDoc, seatCount: Int, policy: ConsensusPolicy) -> TicketResults {
        guard case .ready(let docs) = feeds else {
            return buildTicketResults(ticket: ticket, seatCount: seatCount, slips: [], batches: [], suggestions: [], policy: policy)
        }
        return buildTicketResults(
            ticket: ticket, seatCount: seatCount, slips: docs.slips, batches: docs.batches, suggestions: docs.suggestions,
            policy: policy)
    }

    isolated deinit {
        stop()
    }

    private func stop() {
        for listener in listeners { listener.remove() }
        for listener in imageListeners.values { listener.remove() }
        listeners = []
        imageListeners = [:]
    }

    private func arrived(uid: String, _ apply: (TicketDataModel) -> Void) {
        guard repo?.uid == uid else { return }
        if case .failed = feeds { return }
        apply(self)
        guard let ticket, let slips, let batches, let suggestions else { return }
        feeds = .ready(Docs(ticket: ticket, slips: slips, batches: batches, suggestions: suggestions))
    }

    private func failed(uid: String) {
        guard repo?.uid == uid else { return }
        feeds = .failed
    }

    private func imageArrived(_ slipId: String, _ doc: SlipImagesDoc?, uid: String) {
        guard repo?.uid == uid, imageListeners[slipId] != nil else { return }
        images[slipId] = doc
    }
}
