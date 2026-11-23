import Foundation

// The batch of student notes of web/src/app/act/StudentNotes.tsx, on the iPhone (spec §6.7, plans D8 and Review
// Focus 4): one note at a time on the device, or one template per group in the cloud with each name filled in here.
// Every note is sealed with the class key and its noteAad before it leaves this function; only the app saves it.

/// Why on-device notes stop before the end of the batch. `localUnavailable`: the device has no model to write them
/// (the rest go as templates); `localTimedOut`: the model stopped answering within its deadline (the rest are not
/// asked for).
public enum NoteBatchStop: Equatable, Sendable {
    case none, localUnavailable, localTimedOut
}

/// What a failed on-device note says about the rest of the batch: `OnDeviceModelError.unavailable` (the app's client
/// throws it for `assetsUnavailable`) → `localUnavailable`; `.timedOut` (runOnDevice's deadline) → `localTimedOut`;
/// any other failure → `none`.
public func noteBatchStop(after failure: TaskError) -> NoteBatchStop {
    switch failure.underlying as? OnDeviceModelError {
    case .unavailable?: .localUnavailable
    case .timedOut?: .localTimedOut
    case nil: .none
    }
}

/// What a batch of notes works on.
public struct NoteBatchInput: Sendable {
    public var classId: String
    public var ticketId: String
    public var current: TicketDiagnosis
    /// The approved tickets of the class before this one, for each note's history (`noteFacts`).
    public var previous: [TicketDiagnosis]
    /// The class key on this iPhone: every note is sealed with it.
    public var key: Data
    /// The roster opened on this iPhone, by seat; empty without names. They are also the forbidden texts of every
    /// template call.
    public var names: [Int: String]

    public init(
        classId: String, ticketId: String, current: TicketDiagnosis, previous: [TicketDiagnosis], key: Data,
        names: [Int: String]
    ) {
        self.classId = classId
        self.ticketId = ticketId
        self.current = current
        self.previous = previous
        self.key = key
        self.names = names
    }
}

/// How a batch ended.
public struct NoteBatchOutcome: Equatable, Sendable {
    public enum End: Equatable, Sendable {
        /// Every note was asked for: on the device, or as templates from the start.
        case complete
        /// The device has no model, or its model failed the first note of the batch (plan D8): the rest went as
        /// templates, and the app writes templates for the rest of its session.
        case switchedToTemplates
        /// The device's model stopped writing notes, as the web's "Gemini Nano stopped": a deadline passed, or two
        /// notes in a row failed. The rest were not asked for.
        case deviceStopped
    }

    /// Notes sealed and handed to `save`.
    public var saved: Int
    /// Notes asked for that could not be written or sealed (the ones that stopped the batch among them).
    public var failed: Int
    /// Notes left unasked after the device's model stopped writing them.
    public var notAsked: Int
    public var end: End

    public init(saved: Int, failed: Int, notAsked: Int, end: End) {
        self.saved = saved
        self.failed = failed
        self.notAsked = notAsked
        self.end = end
    }
}

/// The name a note carries, as the web's: the roster's or, without one, the seat number in the class's language
/// ("No. 17" / "N.º 17"). An empty name counts as none.
func noteName(_ seat: Int, names: [Int: String], language: ClassLanguage) -> String {
    if let name = names[seat], !name.isEmpty { return name }
    return language == .es ? "N.º \(seat)" : "No. \(seat)"
}

/// The notes of the students of a group with a result (`settledGroups`), as StudentNotes.tsx writes them, one at a
/// time, with `progress(done, total)` before the first and after each. Each note is sealed with `input.key` bound to
/// `noteAad(classId, ticketId, seat)` and handed to `save` as `notes/{ticketId}-{seat}`'s document, with the real
/// source of its text and `now()` as its time. A cancelled task stops between two notes.
///
/// - `onDevice`: in seat order, `runOnDevice(StudentNoteTask)` with the student's name and `noteFacts` with the
///   earlier tickets, saved as `personal`. A failed note ends the on-device notes when:
///   - a deadline passed (`localTimedOut`), on any note: the rest are not asked for (`deviceStopped`, Review Focus 4);
///   - it is the first note of the batch, whatever the failure (`bad_json` and `route_violation` too), or the device
///     has no model (`localUnavailable`): availability is known only by trying (plan D8), so the rest of the batch
///     switches to templates (`switchedToTemplates`);
///   - it is the second failure in a row, as StudentNotes.tsx's `inARow >= 2`: the rest are not asked for
///     (`deviceStopped`). Only the model's failures count, and a note the model wrote resets the count, even if it
///     could not be sealed.
///   Any other failure counts, and the batch goes on.
/// - Templates (without `onDevice`, or after the switch): for each group with students left, one
///   `runCloud(NoteTemplateTask)` with `cloudModel` and the roster's names as forbidden texts, so no name goes out;
///   `fillTemplate` puts each student's name in on this iPhone, saved as `template`. A failed template fails the notes
///   of its group.
public func writeNotes(
    _ input: NoteBatchInput, onDevice: Bool, client: any ModelClient, cloudModel: String,
    timeoutMs: Double = onDeviceTimeoutMs, now: @escaping @Sendable () -> Double,
    progress: @Sendable (_ done: Int, _ total: Int) async -> Void, save: @Sendable (NoteDoc) async -> Void
) async -> NoteBatchOutcome {
    let ticket = input.current.ticket
    let groups = settledGroups(input.current.diagnosis)
    let seats = groups.flatMap(\.seats).sorted()
    var outcome = NoteBatchOutcome(saved: 0, failed: 0, notAsked: 0, end: .complete)
    var done = 0
    guard !seats.isEmpty else { return outcome }

    /// Seals the note of `seat` and saves it; false if it could not be sealed.
    func seal(_ text: String, seat: Int, kind: NoteKind, source: InferenceSource) async -> Bool {
        guard let aad = try? noteAad(classId: input.classId, ticketId: input.ticketId, seat: seat),
            let sealed = try? TizaCore.seal(key: input.key, plaintext: text, aad: aad)
        else { return false }
        await save(
            NoteDoc(
                ticketId: input.ticketId, classId: input.classId, seat: seat, sealed: sealed, kind: kind, source: source,
                createdAt: now()))
        return true
    }

    func count(_ saved: Bool) async {
        if saved { outcome.saved += 1 } else { outcome.failed += 1 }
        done += 1
        await progress(done, seats.count)
    }

    await progress(0, seats.count)
    var left = onDevice ? [] : seats
    if onDevice {
        var inARow = 0  // the model's failures in a row
        notes: for (i, seat) in seats.enumerated() {
            if Task.isCancelled { return outcome }
            let note = StudentNoteInput(
                language: ticket.language, studentName: noteName(seat, names: input.names, language: ticket.language),
                facts: noteFacts(input.current, previous: input.previous, seat: seat))
            let result = await runOnDevice(StudentNoteTask.self, client, note, timeoutMs: timeoutMs)
            if Task.isCancelled { return outcome }
            switch result {
            case .success(let s):
                inARow = 0
                await count(await seal(s.output.text, seat: seat, kind: .personal, source: s.source))
            case .failure(let error):
                inARow += 1
                let stop = noteBatchStop(after: error)
                if stop != .localTimedOut && (stop == .localUnavailable || i == 0) {
                    outcome.end = .switchedToTemplates
                    left = Array(seats[i...])
                    break notes
                }
                await count(false)
                if stop == .localTimedOut || inARow >= 2 {
                    outcome.end = .deviceStopped
                    outcome.notAsked = seats.count - (i + 1)
                    return outcome
                }
            }
        }
    }

    let forbidden = Array(input.names.values)
    for group in groups {
        let groupSeats = group.seats.filter(left.contains)
        guard !groupSeats.isEmpty else { continue }
        if Task.isCancelled { return outcome }
        let result = await runCloud(
            NoteTemplateTask.self, client, noteTemplateInput(ticket, group.key), model: cloudModel,
            forbiddenTexts: forbidden)
        if Task.isCancelled { return outcome }
        for seat in groupSeats {
            guard case .success(let s) = result else {
                await count(false)
                continue
            }
            let text = fillTemplate(s.output.text, name: noteName(seat, names: input.names, language: ticket.language))
            await count(await seal(text, seat: seat, kind: .template, source: s.source))
        }
    }
    return outcome
}
