import FirebaseFirestore
import Observation
import SwiftUI
import TizaCore

/// The read page of a ticket, as the web's (web/src/app/pages/Read.tsx) for a device that reads only in the cloud
/// (plan D5). What it shows comes from TizaCore's readPageState, over the slips' documents alone, so every device sees
/// the same states:
///
/// - One status line by the ticket's recipe: the engine's progress, the next readings in the cloud, or why the slips
///   wait (the computer, no connection, Only my devices). With no device that can read, the page offers to enter the
///   answers by hand, which until task 14 goes to the ticket's Review section.
/// - "Read now in the cloud" when images may go to the cloud and pressing it would give the cloud something to read:
///   it writes the marks that re-arm the exhausted cloud keys (cloudRearmFor) and sends the ticket to the cloud for
///   this session.
/// - Each slip with its number and name (if this iPhone opens the roster), the badge of each real source of its
///   readings (slipSources, never the recipe) and each box's status.
struct ReadView: View {
    let ticketId: String
    let ticket: TicketDoc
    /// "Enter by hand".
    let onEnterByHand: () -> Void

    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var model = ReadModel()

    var body: some View {
        Group {
            switch model.feeds {
            case .loading:
                message(tr("common.loading"))
            case .failed:
                message(tr("read.loadError"))
            case .ready(let slips, let batches):
                content(slips.map { queueSlip(id: $0.id, slip: $0.doc, ticket: ticket, batches: batches) })
            }
        }
        .background(Theme.paper)
        .navigationTitle(tr("ticket.page.read"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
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

    private func content(_ slips: [QueueSlip]) -> some View {
        let host = session.engine
        let page = readPageState(
            slips, routing: host.routing(now: epochMilliseconds()), forced: host.isForced(ticketId),
            pending: model.pending, progress: host.progress, config: session.config)
        return List {
            if page.line != nil || page.offer != .hidden {
                Section {
                    if let line = page.line { statusLine(line) }
                    offer(page.offer, slips)
                }
            }
            Section {
                if slips.isEmpty {
                    Text(tr("read.slips.empty")).foregroundStyle(Theme.slate)
                }
                ForEach(Array(slips.enumerated()), id: \.element.id) { k, q in
                    slipRow(q, page.statuses[k])
                }
            } header: {
                Text(tr("read.slips.title"))
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                    .textCase(nil)
            }
        }
        .scrollContentBackground(.hidden)
    }

    // MARK: - Status and "Read now in the cloud"

    @ViewBuilder private func statusLine(_ line: ReadStatusLine) -> some View {
        switch line {
        case .reading(let done, let total):
            Text(tr("read.progress.cloud", done, total))
                .foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.updatesFrequently)
        case .nextInCloud:
            Text(tr("read.next.cloud")).foregroundStyle(Theme.ink)
        case .waitingForComputer:
            Notice(text: tr("read.wait.computer"), warning: false)
        case .waitingForComputerDevicesOnly:
            Notice(text: tr("read.wait.devicesOnly.ios"), warning: false)
        case .offline:
            Notice(text: tr("read.wait.offline"), warning: false)
        case .noReader:
            VStack(alignment: .leading, spacing: 8) {
                Notice(text: tr("read.none"), warning: true)
                Button(tr("read.manual")) {
                    dismiss()
                    onEnterByHand()
                }
                .buttonStyle(OutlineButtonStyle())
            }
        }
    }

    @ViewBuilder private func offer(_ offer: CloudOffer, _ slips: [QueueSlip]) -> some View {
        switch offer {
        case .hidden:
            EmptyView()
        case .reading:
            Text(tr("read.forced")).foregroundStyle(Theme.ink)
        case .button(let nothingLeft):
            VStack(alignment: .leading, spacing: 8) {
                if nothingLeft {
                    Text(tr("read.forcedNone")).foregroundStyle(Theme.slate)
                }
                Button(tr("read.forceCloud")) { readInCloud(slips) }
                    .buttonStyle(OutlineButtonStyle())
            }
        }
    }

    /// A new request, as the web's readInCloud: the marks of the open slips go to Firestore (a reload does not undo
    /// them, and every device's engine sees them) and to the page until the slips show them; the ticket goes to the
    /// cloud for this session.
    private func readInCloud(_ slips: [QueueSlip]) {
        let marks = cloudRearmMarks(slips)
        model.pending = marks
        session.engine.forceCloud(ticketId: ticketId)
        guard let repo = session.repo else { return }
        for (slipId, mark) in marks { repo.rearmCloudReads(slipId: slipId, rearm: mark) }
    }

    // MARK: - Slips

    private func slipRow(_ q: QueueSlip, _ statuses: [DisplayStatus]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(session.roster.displayName(classId: ticket.classId, seat: q.slip.seat))
                .font(.headline)
                .foregroundStyle(Theme.ink)
            SourceBadges(readings: q.readings)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), alignment: .leading)], alignment: .leading, spacing: 6) {
                ForEach(Array(statuses.enumerated()), id: \.offset) { i, status in
                    BoxTag(n: i + 1, status: status)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(tr("read.slip.boxes"))
        }
        .padding(.vertical, 4)
    }
}

/// One badge per real source of a slip's readings (slipSources), as the web's SourceBadges: the cloud's names the cloud
/// models of those readings. Without machine readings, nothing.
private struct SourceBadges: View {
    let readings: [BoxReading]

    var body: some View {
        let summary = slipSources(readings)
        let cloudModels = summary.models.filter { m in
            readings.contains { $0.reading.source == .inCloud && $0.reading.model.utf16.elementsEqual(m.utf16) }
        }.joined(separator: ", ")
        if !summary.sources.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(summary.sources, id: \.self) { source in
                    SourceBadge(source: source, task: .read, model: source == .inCloud && !cloudModels.isEmpty ? cloudModels : nil)
                }
            }
        }
    }
}

/// A box: its number and its status, with the web's tones.
private struct BoxTag: View {
    let n: Int
    let status: DisplayStatus

    var body: some View {
        HStack(spacing: 8) {
            Text(verbatim: "\(n)")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.slate)
                .frame(minWidth: 16, alignment: .trailing)
            Text(tr("read.status.\(status.rawValue)"))
                .font(.subheadline)
                .foregroundStyle(review ? Theme.ink : pending ? Theme.ink : Theme.chalk)
                .padding(.horizontal, 8)
                .padding(.vertical, 2)
                .background(review ? Theme.warnSoft : pending ? Theme.slateSoft : Theme.chalkSoft, in: RoundedRectangle(cornerRadius: Theme.radius))
                .overlay {
                    if review {
                        RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.warn.opacity(0.45), lineWidth: 1)
                    }
                }
        }
        .accessibilityElement(children: .combine)
    }

    private var pending: Bool { status == .pending || status == .pendingRetrying }
    private var review: Bool { status == .toReview }
}

/// A notice: a coloured edge on a soft background, as the web's banner.
private struct Notice: View {
    let text: String
    let warning: Bool

    var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 10)
            .padding(.leading, 14)
            .padding(.trailing, 8)
            .background(warning ? Theme.warnSoft : Theme.slateSoft, in: RoundedRectangle(cornerRadius: Theme.radius))
            .overlay(alignment: .leading) {
                UnevenRoundedRectangle(topLeadingRadius: Theme.radius, bottomLeadingRadius: Theme.radius)
                    .fill(warning ? Theme.warn : Theme.slate)
                    .frame(width: 4)
            }
    }
}

/// A secondary action, as the web's secondary button: chalk text on the card, with a line, at least 44 pt high.
private struct OutlineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.chalk)
            .frame(maxWidth: .infinity, minHeight: Theme.target)
            .padding(.horizontal, 16)
            .background(
                RoundedRectangle(cornerRadius: Theme.radius)
                    .fill(configuration.isPressed ? Theme.chalkSoft : Theme.card))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.chalk.opacity(0.6), lineWidth: 1))
    }
}

/// The listeners of the read page: the ticket's slips and its reading batches, for the signed-in user; and the marks
/// this page wrote with "Read now in the cloud", until the slips show them.
@MainActor @Observable final class ReadModel {
    enum Feeds {
        case loading, failed
        case ready(slips: [(id: String, doc: SlipDoc)], batches: [ReadingBatchDoc])
    }

    private(set) var feeds: Feeds = .loading
    var pending: [String: CloudRearm] = [:]

    @ObservationIgnored private var uid: String?
    @ObservationIgnored private var listeners: [any ListenerRegistration] = []
    @ObservationIgnored private var slips: [(id: String, doc: SlipDoc)]?
    @ObservationIgnored private var batches: [ReadingBatchDoc]?

    func start(_ repo: FirestoreRepo?, ticketId: String) {
        for listener in listeners { listener.remove() }
        listeners = []
        feeds = .loading
        pending = [:]
        slips = nil
        batches = nil
        uid = repo?.uid
        guard let repo else { return }
        let uid = repo.uid
        listeners.append(
            repo.subscribeSlips(
                ticketId: ticketId,
                { [weak self] entries in
                    let slips = entries.map { (id: $0.id, doc: $0.doc) }
                    Task { @MainActor in self?.slipsArrived(slips, uid: uid) }
                },
                onError: { [weak self] in Task { @MainActor in self?.failed(uid: uid) } }))
        listeners.append(
            repo.subscribeReadings(
                ticketId: ticketId, { [weak self] batches in Task { @MainActor in self?.batchesArrived(batches, uid: uid) } },
                onError: { [weak self] in Task { @MainActor in self?.failed(uid: uid) } }))
    }

    isolated deinit {
        for listener in listeners { listener.remove() }
    }

    private func slipsArrived(_ s: [(id: String, doc: SlipDoc)], uid: String) {
        guard self.uid == uid else { return }
        slips = s
        publish()
    }

    private func batchesArrived(_ b: [ReadingBatchDoc], uid: String) {
        guard self.uid == uid else { return }
        batches = b
        publish()
    }

    private func failed(uid: String) {
        guard self.uid == uid else { return }
        feeds = .failed
    }

    /// Ready once both listeners have answered, as the web's useTicketSlips.
    private func publish() {
        if case .failed = feeds { return }
        guard let slips, let batches else { return }
        feeds = .ready(slips: slips, batches: batches)
    }
}
