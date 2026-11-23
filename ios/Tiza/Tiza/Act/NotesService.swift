import FirebaseFirestore
import Foundation
import Observation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "notes")

/// The student notes of this iPhone (spec §6.7), as web/src/app/act/StudentNotes.tsx, around TizaCore's `writeNotes`.
/// The session owns it, so a batch goes on while the teacher looks at another screen, and what plan D8 learns lasts
/// the whole app session:
///
/// - A note goes only through Apple's on-device model, with the student's name (the roster's, from RosterService;
///   without one, the number), after reading the approved tickets of the class before this one for the history.
/// - If that model is not on this iPhone (or did not answer the first note of a batch), the batch switches, online, to
///   one template per group in the cloud, paced on the app's pacer (R4), with the names filled in here, and every
///   later batch of this app session starts with templates (`onDeviceUnavailable`, ruling R17d). Offline, the batch
///   ends instead, and so does a batch that switched while the app was not active: neither sets the flag.
/// - The first expired deadline, or two failed notes in a row (as the web), ends a batch; the next one tries the
///   device again. A note whose answer held no JSON object is asked again once first (ruling R17g). Each note asked
///   again, and each failed note, is logged with its seat and why (code and rule only, category `notes`).
/// - Each note is sealed with the class key and saved as it is written; one batch at a time. A change of user cancels
///   the batch between two notes.
@MainActor @Observable final class NotesService {
    enum Phase: Equatable {
        /// Reading the earlier tickets of the class.
        case history
        /// `done` of `total` notes written.
        case writing(done: Int, total: Int)
    }

    struct Run: Equatable {
        let ticketId: String
        var phase: Phase
    }

    /// How the last batch of a ticket ended, for its notices.
    struct Outcome: Equatable {
        let ticketId: String
        let result: NoteBatchOutcome
    }

    /// What a batch writes on: the documents of a ticket the Act screen has, and what this iPhone holds of its class.
    struct Request: Sendable {
        let repo: FirestoreRepo
        let ticketId: String
        let ticket: TicketDoc
        let seatCount: Int
        let diagnosis: Diagnosis
        /// The class key on this iPhone (`classKey`).
        let key: Data
        /// The roster opened on this iPhone; empty without names.
        let names: [Int: String]
        /// The text model of the templates (`textModels[0]`).
        let cloudModel: String
        let policy: ConsensusPolicy
        /// The app's connection now (Connectivity.onlineNow): offline the batch never switches to templates.
        let online: @Sendable () -> Bool
    }

    /// Apple's on-device model could not write a note in this app session (plan D8): until the app starts again, notes
    /// go as templates by group.
    private(set) var onDeviceUnavailable = false
    /// The batch being written, if any.
    private(set) var run: Run?
    /// How the last batch ended, until the teacher dismisses it or another starts.
    private(set) var last: Outcome?
    /// The app is in the foreground and active; the session sets it from the scene phase.
    @ObservationIgnored var appActive = false {
        didSet { if !appActive && run != nil { inactiveDuringRun = true } }
    }

    @ObservationIgnored private var uid: String?
    @ObservationIgnored private var task: Task<Void, Never>?
    /// The app was not active at some point of the running batch: a failure then (Apple documents that a session in
    /// the background may be refused) does not rule the model out for the app session (ruling R17d).
    @ObservationIgnored private var inactiveDuringRun = false

    /// The class key on this iPhone, only when it opens the class (or the class has no roster): the web's `sealKey`.
    /// Without it nothing is written, and saved notes do not open.
    static func classKey(_ classId: String, roster: RosterService) -> Data? {
        roster.status(of: classId) == .linked ? ClassKeyStore().load(classId) : nil
    }

    /// Drops the batch and the notices of the previous user; what D8 learned stays, since it is about this iPhone.
    func reset(uid: String?) {
        task?.cancel()
        task = nil
        run = nil
        last = nil
        self.uid = uid
    }

    func dismissOutcome() {
        last = nil
    }

    /// Writes the notes of the ticket's students with a result: on the device unless D8 already ruled it out, with
    /// templates otherwise. Does nothing while another batch runs.
    func write(_ request: Request) {
        guard run == nil, request.repo.uid == uid else { return }
        let onDevice = !onDeviceUnavailable
        let uid = request.repo.uid
        let ticketId = request.ticketId
        last = nil
        inactiveDuringRun = !appActive
        let total = settledGroups(request.diagnosis).reduce(0) { $0 + $1.seats.count }
        run = Run(ticketId: ticketId, phase: onDevice ? .history : .writing(done: 0, total: total))
        // The session owns the service for the whole app session, so the batch holds it until it ends.
        task = Task {
            let previous = onDevice ? await Self.earlierTickets(request) : []
            guard !Task.isCancelled else { return }
            let input = NoteBatchInput(
                classId: request.ticket.classId, ticketId: ticketId,
                current: TicketDiagnosis(ticket: request.ticket.content, diagnosis: request.diagnosis),
                previous: previous, key: request.key, names: request.names)
            let repo = request.repo
            let outcome = await writeNotes(
                input, onDevice: onDevice, client: FirebaseModelClient(), cloudModel: request.cloudModel,
                online: request.online, pace: { await AppPacer.shared.wait(for: $0) }, now: { epochMilliseconds() },
                progress: { done, total in await self.progressed(ticketId, done, total, uid: uid) },
                save: { note in repo.saveNote(note) })
            finished(ticketId, outcome, uid: uid)
        }
    }

    private func progressed(_ ticketId: String, _ done: Int, _ total: Int, uid: String) {
        guard self.uid == uid, run?.ticketId.utf16.elementsEqual(ticketId.utf16) == true else { return }
        run?.phase = .writing(done: done, total: total)
    }

    private func finished(_ ticketId: String, _ outcome: NoteBatchOutcome, uid: String) {
        guard self.uid == uid, run?.ticketId.utf16.elementsEqual(ticketId.utf16) == true else { return }
        if outcome.end == .switchedToTemplates && !inactiveDuringRun { onDeviceUnavailable = true }
        run = nil
        task = nil
        last = Outcome(ticketId: ticketId, result: outcome)
        // Only the seat and the code or rule: never a name, a note or the model's answer.
        for retry in outcome.retried {
            log.notice("notes: seat \(retry.seat) asked again after: \(retry.reason, privacy: .public)")
        }
        for failure in outcome.failures {
            log.notice("notes: seat \(failure.seat) failed: \(failure.reason, privacy: .public)")
        }
        log.notice(
            "notes: saved \(outcome.saved) failed \(outcome.failed) not asked \(outcome.notAsked) end \(String(describing: outcome.end), privacy: .public)"
        )
        if outcome.end == .switchedToTemplates && inactiveDuringRun {
            log.notice("notes: the app was not active during the batch, so the next one tries the device again")
        }
    }

    /// The approved tickets of the class before this one (by `approvedAt`), each with its diagnosis from its documents
    /// (TizaCore's buildTicketResults, the results' own), as the web's PreviousTickets. A ticket that cannot be read is
    /// left out, and the notes go without that part of the history. Offline, Firestore answers from its cache.
    private nonisolated static func earlierTickets(_ request: Request) async -> [TicketDiagnosis] {
        let repo = request.repo
        let before = request.ticket.approvedAt ?? .infinity
        let tickets: FirestoreRepo.Entries<TicketDoc>
        do {
            tickets = try await repo.getTickets(classId: request.ticket.classId)
        } catch {
            log.warning("notes: the earlier tickets could not be read; the notes go without their history")
            return []
        }
        let earlier = tickets.filter { entry in
            !entry.id.utf16.elementsEqual(request.ticketId.utf16) && entry.doc.status == .approved
                && entry.doc.approvedAt.map { $0 < before } == true
        }
        var out: [TicketDiagnosis] = []
        for entry in earlier {
            do {
                async let slips = repo.getSlips(ticketId: entry.id)
                async let batches = repo.getReadings(ticketId: entry.id)
                async let suggestions = repo.getSuggestions(ticketId: entry.id)
                let results = buildTicketResults(
                    ticket: entry.doc, seatCount: request.seatCount, slips: try await slips, batches: try await batches,
                    suggestions: try await suggestions, policy: request.policy)
                out.append(TicketDiagnosis(ticket: entry.doc.content, diagnosis: results.diagnosis))
            } catch {
                log.warning("notes: earlier ticket \(entry.id, privacy: .public) could not be read; its history is left out")
            }
        }
        return out
    }
}

/// The saved notes of a ticket (of iOS or of the web), opened with the class key of this iPhone and their noteAad (the
/// ticket's class and the ticket), as the web's useOpenedNotes: by seat. A note that does not open says so, and is not
/// logged.
@MainActor @Observable final class SavedNotesModel {
    struct Note: Identifiable {
        let seat: Int
        /// nil: it does not open with this iPhone's key.
        let text: String?
        let kind: NoteKind
        let source: InferenceSource

        var id: Int { seat }
    }

    /// nil until the notes arrive or without a key to open them.
    private(set) var notes: [Note]?

    @ObservationIgnored private var uid: String?
    @ObservationIgnored private var listener: (any ListenerRegistration)?
    @ObservationIgnored private var docs: [NoteDoc]?
    @ObservationIgnored private var classId = ""
    @ObservationIgnored private var ticketId = ""
    @ObservationIgnored private var key: Data?

    func start(_ repo: FirestoreRepo?, ticketId: String, classId: String) {
        listener?.remove()
        listener = nil
        docs = nil
        notes = nil
        uid = repo?.uid
        self.ticketId = ticketId
        self.classId = classId
        guard let repo else { return }
        let uid = repo.uid
        listener = repo.subscribeNotes(
            ticketId: ticketId,
            { [weak self] entries in
                let docs = entries.map(\.doc)
                Task { @MainActor in self?.arrived(docs, uid: uid) }
            },
            onError: { [weak self] in Task { @MainActor in self?.arrived([], uid: uid) } })
    }

    /// Opens the notes again with `key`: the key on this iPhone, or nil without one that opens the class.
    func open(with key: Data?) {
        self.key = key
        reopen()
    }

    isolated deinit {
        listener?.remove()
    }

    private func arrived(_ docs: [NoteDoc], uid: String) {
        guard self.uid == uid else { return }
        self.docs = docs
        reopen()
    }

    private func reopen() {
        guard let docs, let key else {
            notes = nil
            return
        }
        notes = docs.map { doc in
            let aad = try? noteAad(classId: classId, ticketId: ticketId, seat: doc.seat)
            // Another key, or a broken envelope: it shows that it does not open, without logging anything.
            let text = aad.flatMap { try? TizaCore.open(key: key, envelope: doc.sealed, aad: $0) }
            return Note(seat: doc.seat, text: text, kind: doc.kind, source: doc.source)
        }
    }
}
