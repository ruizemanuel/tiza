import Observation
import SwiftUI
import TizaCore

/// "Act" for a ticket (spec §6.7), as the web's Act page without the reteach plan (iOS shows a plan on the results and
/// never writes one, plan D14):
///
/// - Notes for each student, written on this iPhone with Apple's on-device model, one at a time with their progress;
///   without that model, one template per group in the cloud with the names filled in here, and the screen says why
///   (`NotesService`, plan D8). Without the class key on this iPhone, nothing is written, and the screen says how to
///   link it. The saved notes (of iOS or of the web) open with the key and show their real source; each one, and all of
///   them together, go out through the share sheet.
/// - The message for the families, through the hybrid session (plan D9), with the source that answered and a share
///   button. It is not saved.
///
/// Everything comes from the documents alone (TizaCore's buildTicketResults), as the results.
struct ActView: View {
    let ticketId: String

    @Environment(Session.self) private var session
    @State private var data = TicketDataModel()
    @State private var saved = SavedNotesModel()

    var body: some View {
        Group {
            switch data.feeds {
            case .loading:
                notice(tr("common.loading"))
            case .failed:
                notice(tr("results.loadError"))
            case .ready(let docs):
                if let ticket = docs.ticket {
                    // Without the class there is no class size: as the web, the page cannot be shown.
                    if let classDoc = session.roster.classes[ticket.classId] {
                        content(ticket, classDoc)
                    } else {
                        notice(tr("results.loadError"))
                    }
                } else {
                    notice(tr("ticket.notFound"))
                }
            }
        }
        .background(Theme.paper)
        .navigationTitle(tr("ticket.page.act"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .onChange(of: session.repo?.uid, initial: true) {
            data.start(session.repo, ticketId: ticketId, suggestions: true)
        }
        .onChange(of: NotesTarget(uid: session.repo?.uid, classId: classId), initial: true) {
            if let classId { saved.start(session.repo, ticketId: ticketId, classId: classId) }
        }
        // Also each time the screen comes back: the phone may have been linked on the class screen meanwhile.
        .task(id: KeyTarget(classId: classId, status: classId.map { session.roster.status(of: $0) })) {
            saved.open(with: classId.flatMap { NotesService.classKey($0, roster: session.roster) })
        }
    }

    /// The ticket's class, once the ticket has arrived.
    private var classId: String? {
        if case .ready(let docs) = data.feeds { docs.ticket?.classId } else { nil }
    }

    private func notice(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Theme.slate)
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func content(_ ticket: TicketDoc, _ classDoc: ClassDoc) -> some View {
        let results = data.results(ticket, seatCount: classDoc.seatCount, policy: session.policy)
        return List {
            NotesSection(ticketId: ticketId, ticket: ticket, classDoc: classDoc, diagnosis: results.diagnosis, saved: saved)
            MessageSection(ticket: ticket, classDoc: classDoc, diagnosis: results.diagnosis)
        }
        .scrollContentBackground(.hidden)
    }
}

private struct NotesTarget: Equatable {
    let uid: String?
    let classId: String?
}

private struct KeyTarget: Equatable {
    let classId: String?
    let status: RosterService.Status?
}

/// A section's title, as the other screens'.
@MainActor private func sectionTitle(_ text: String) -> some View {
    Text(text)
        .font(.headline)
        .foregroundStyle(Theme.ink)
        .textCase(nil)
}

/// The share button of a text: the system's share sheet, which can also copy it.
@MainActor private func shareButton(_ text: String, label: String) -> some View {
    ShareLink(item: text) {
        Label(label, systemImage: "square.and.arrow.up")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.chalk)
            .frame(minHeight: Theme.target)
    }
    .buttonStyle(.borderless)
}

// MARK: - Notes

private struct NotesSection: View {
    let ticketId: String
    let ticket: TicketDoc
    let classDoc: ClassDoc
    let diagnosis: Diagnosis
    let saved: SavedNotesModel

    @Environment(Session.self) private var session

    var body: some View {
        Section {
            if status != .linked {
                Text(tr(status == .badKey ? "act.notes.badKey" : "act.notes.noKey"))
                    .foregroundStyle(Theme.ink)
                NavigationLink {
                    ClassView(classId: ticket.classId)
                } label: {
                    Text(tr("act.notes.classPage"))
                        .foregroundStyle(Theme.ink)
                        .frame(minHeight: Theme.target, alignment: .leading)
                }
            } else if seats.isEmpty {
                Text(tr("act.nothingYet")).foregroundStyle(Theme.slate)
            } else {
                Text(tr(templates ? "act.notes.leadTemplate.ios" : "act.notes.leadDevice.ios"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.slate)
                Button(tr(templates ? "act.notes.writeTemplates" : "act.notes.writeDevice"), action: write)
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!canWrite)
                if let line = statusLine {
                    Text(line)
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Theme.slate)
                        .accessibilityAddTraits(.updatesFrequently)
                }
                if skipped {
                    Text(tr("act.notes.skipped"))
                        .font(.footnote)
                        .foregroundStyle(Theme.slate)
                }
                if let text = outcomeText {
                    Banner(tone: .error, text: text) { session.notes.dismissOutcome() }
                        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                }
            }
        } header: {
            sectionTitle(tr("act.notes.title"))
        }
        if status == .linked, let notes = saved.notes, !notes.isEmpty {
            Section {
                ForEach(notes) { note in
                    card(note)
                }
                shareButton(allNotes(notes), label: tr("act.notes.shareAll.ios"))
            }
        }
    }

    private var status: RosterService.Status { session.roster.status(of: ticket.classId) }

    /// The students who get a note: those of a group with a result.
    private var seats: [Int] { settledGroups(diagnosis).flatMap(\.seats) }

    /// Some students get no note: still to read or review, or they did not submit.
    private var skipped: Bool { diagnosis.groups.contains { $0.key == .toReview || $0.key == .notSubmitted } }

    /// Plan D8 ruled the device's model out for this app session: notes go as templates by group.
    private var templates: Bool { session.notes.onDeviceUnavailable }

    /// This ticket's batch, if it is the one being written.
    private var run: NotesService.Run? {
        session.notes.run.flatMap { $0.ticketId.utf16.elementsEqual(ticketId.utf16) ? $0 : nil }
    }

    /// One batch at a time; templates need the cloud, notes on the device do not.
    private var canWrite: Bool {
        session.repo != nil && session.notes.run == nil && (!templates || session.online)
    }

    private var statusLine: String? {
        if let run {
            switch run.phase {
            case .history: return tr("act.notes.history")
            case .writing(let done, let total): return tr("act.notes.progress", min(done + 1, total), total)
            }
        }
        return templates && !session.online ? tr("act.offline") : nil
    }

    /// What the last batch of this ticket left to say, as the web's notices: Apple's model stopped writing notes, or
    /// it answered but its notes did not pass the checks (with every note not written, the failed ones and those not
    /// asked for), or notes that could not be written.
    private var outcomeText: String? {
        guard let last = session.notes.last, last.ticketId.utf16.elementsEqual(ticketId.utf16) else { return nil }
        let r = last.result
        let missing = r.failed + r.notAsked
        switch r.end {
        case .deviceStopped:
            return tr(missing == 1 ? "act.notes.deviceStopped.one.ios" : "act.notes.deviceStopped.other.ios", missing)
        case .checksFailed:
            return tr(missing == 1 ? "act.notes.checksFailed.one.ios" : "act.notes.checksFailed.other.ios", missing)
        case .complete, .switchedToTemplates:
            break
        }
        guard r.failed > 0 else { return nil }
        return tr(r.failed == 1 ? "act.notes.failed.one" : "act.notes.failed.other", r.failed)
    }

    private func write() {
        guard canWrite, let repo = session.repo, let key = NotesService.classKey(ticket.classId, roster: session.roster)
        else { return }
        session.notes.write(
            NotesService.Request(
                repo: repo, ticketId: ticketId, ticket: ticket, seatCount: classDoc.seatCount, diagnosis: diagnosis,
                key: key, names: session.roster.names(for: ticket.classId) ?? [:],
                cloudModel: session.config.textModels.first ?? "", policy: session.policy,
                online: { [connectivity = session.connectivity] in connectivity.onlineNow }))
    }

    /// A note: whose it is, the text, its real source and how to share it. A note that does not open says so.
    private func card(_ note: SavedNotesModel.Note) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(session.roster.displayName(classId: ticket.classId, seat: note.seat))
                .font(.headline)
                .foregroundStyle(Theme.ink)
            if let text = note.text {
                Text(text)
                    .foregroundStyle(Theme.ink)
                    .textSelection(.enabled)
                SourceBadge(source: note.source, task: note.kind == .personal ? .note : .template, model: nil)
                shareButton(text, label: tr("act.share.share"))
            } else {
                Text(tr("act.notes.unreadable"))
                    .foregroundStyle(Theme.error)
            }
        }
        .padding(.vertical, 4)
    }

    /// Every note that opens, each after whose it is, to share them all at once.
    private func allNotes(_ notes: [SavedNotesModel.Note]) -> String {
        notes.compactMap { note in
            note.text.map { "\(session.roster.displayName(classId: ticket.classId, seat: note.seat))\n\($0)" }
        }.joined(separator: "\n\n")
    }
}

// MARK: - The message for the families

private struct MessageSection: View {
    let ticket: TicketDoc
    let classDoc: ClassDoc
    let diagnosis: Diagnosis

    @Environment(Session.self) private var session
    @State private var model = ClassMessageModel()

    var body: some View {
        Section {
            Text(tr("act.message.lead.ios"))
                .font(.subheadline)
                .foregroundStyle(Theme.slate)
            if let message = model.message {
                VStack(alignment: .leading, spacing: 6) {
                    Text(message.text)
                        .foregroundStyle(Theme.ink)
                        .textSelection(.enabled)
                    SourceBadge(source: message.source, task: .message, model: message.model)
                    shareButton(message.text, label: tr("act.share.share"))
                }
                .padding(.vertical, 4)
            }
            Button(buttonTitle, action: write)
                .buttonStyle(PrimaryButtonStyle())
                .disabled(!canWrite)
            if !hasGroups {
                Text(tr("act.nothingYet")).foregroundStyle(Theme.slate)
            }
            if let failure = model.failure {
                Banner(tone: .error, text: tr("act.failure.\(failure.rawValue)")) { model.failure = nil }
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
            }
        } header: {
            sectionTitle(tr("act.message.title"))
        }
    }

    private var hasGroups: Bool { !settledGroups(diagnosis).isEmpty }

    private var canWrite: Bool { hasGroups && !model.busy }

    private var buttonTitle: String {
        model.busy ? tr("act.message.working") : model.message == nil ? tr("act.message.write") : tr("act.rewrite")
    }

    /// The anonymous message, by the hybrid session with `textModels[0]` behind Apple's model; as it may reach the
    /// cloud, the roster's names go as forbidden texts.
    private func write() {
        guard canWrite else { return }
        model.write(
            classMessageInput(ticket.content, diagnosis, seatCount: classDoc.seatCount),
            cloudModel: session.config.textModels.first ?? "",
            forbidden: Array((session.roster.names(for: ticket.classId) ?? [:]).values))
    }
}

/// The message of the screen: written on demand, never saved.
@MainActor @Observable final class ClassMessageModel {
    struct Message {
        let text: String
        let source: InferenceSource
        /// The cloud model asked for if the cloud answered.
        let model: String
    }

    private(set) var message: Message?
    private(set) var busy = false
    var failure: TaskFailure?

    func write(_ input: ClassMessageInput, cloudModel: String, forbidden: [String]) {
        guard !busy else { return }
        busy = true
        failure = nil
        Task {
            let result = await runPreferOnDevice(
                ClassMessageTask.self, FirebaseModelClient(), input, cloudModel: cloudModel, forbiddenTexts: forbidden)
            busy = false
            switch result {
            case .success(let s): message = Message(text: s.output.text, source: s.source, model: s.model)
            case .failure(let e): failure = e.failure
            }
        }
    }
}
