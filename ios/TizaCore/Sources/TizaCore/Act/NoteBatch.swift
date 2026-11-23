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

/// A note of the batch that was not written: its seat and why, by code and rule only (noteFailureReason, or
/// `seal_failed`), so the app can log it without a name, a note or the model's answer.
public struct NoteFailure: Equatable, Sendable {
    public var seat: Int
    public var reason: String

    public init(seat: Int, reason: String) {
        self.seat = seat
        self.reason = reason
    }
}

/// Whether a failed on-device note is asked again, once, before it counts (ruling R17g): only when its answer held no
/// JSON object (`bad_json` with `no_json_object` or `malformed_json`; Apple's model sometimes answers a note without
/// one, live walk-through W1). An answer that broke a note rule, had other text around its object or came from
/// another source, and any model error, count at once.
func asksNoteAgain(after error: TaskError) -> Bool {
    error.failure == .badJson && (error.rule == "no_json_object" || error.rule == "malformed_json")
}

/// Why a call failed, to log: the runner's code, with the rule a `bad_json` answer broke (`bad_json:bracketed`,
/// `bad_json:malformed_json`…, TaskError.rule), or for a `model_error` what the client threw: `timed_out`,
/// `unavailable`, or any other error's domain and code (`model_error:<domain>#<code>`), never its message, which may
/// quote the note.
public func noteFailureReason(_ error: TaskError) -> String {
    if let rule = error.rule { return "\(error.failure.rawValue):\(rule)" }
    guard error.failure == .modelError, let underlying = error.underlying else { return error.failure.rawValue }
    switch underlying as? OnDeviceModelError {
    case .timedOut?: return "model_error:timed_out"
    case .unavailable?: return "model_error:unavailable"
    case nil:
        let ns = underlying as NSError
        return "model_error:\(ns.domain)#\(ns.code)"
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
        /// Online, the device has no model, or its model did not answer the first note of the batch (plan D8 as
        /// narrowed by ruling R17d): the rest went as templates, and the app writes templates for the rest of its
        /// session.
        case switchedToTemplates
        /// The device's model stopped writing notes, as the web's "Gemini Nano stopped": a deadline passed, two notes
        /// in a row failed and the model failed to answer one of them, or offline the model is missing or did not
        /// answer the first note (no templates offline). The rest were not asked for.
        case deviceStopped
        /// Two notes in a row failed and each was an answer that did not pass the note's checks (`bad_json`,
        /// `route_violation`): the model answered, so it did not stop (live walk-through W1). The rest were not asked
        /// for.
        case checksFailed
    }

    /// Notes sealed and handed to `save`.
    public var saved: Int
    /// Notes asked for that could not be written or sealed (the ones that stopped the batch among them).
    public var failed: Int
    /// Notes left unasked after the device's model stopped writing them.
    public var notAsked: Int
    public var end: End
    /// Each note counted in `failed`, in the order they failed, with why.
    public var failures: [NoteFailure]
    /// Each note asked again because its first answer held no JSON object (ruling R17g), with why the first failed.
    public var retried: [NoteFailure]

    public init(
        saved: Int, failed: Int, notAsked: Int, end: End, failures: [NoteFailure] = [], retried: [NoteFailure] = []
    ) {
        self.saved = saved
        self.failed = failed
        self.notAsked = notAsked
        self.end = end
        self.failures = failures
        self.retried = retried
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
///   earlier tickets, saved as `personal`. A note whose answer held no JSON object is asked again once, with a fresh
///   call, and only a note that fails again counts (`asksNoteAgain`, ruling R17g; listed in `retried`); on-device
///   calls are not paced. A failed note ends the on-device notes when:
///   - a deadline passed (`localTimedOut`), on any note: the rest are not asked for (`deviceStopped`, Review Focus 4);
///   - the device has no model (`localUnavailable`), on any note, or the model did not answer the first note of the
///     batch (a `model_error`): availability is known only by trying (plan D8, narrowed by ruling R17d), so online
///     (`online()` at that moment) the rest of the batch switches to templates (`switchedToTemplates`); offline,
///     where templates cannot be written, the rest are not asked for (`deviceStopped`). A first note the model
///     answered but that failed its checks (`bad_json`, `route_violation`) counts like any later one;
///   - it is the second failure in a row, as StudentNotes.tsx's `inARow >= 2`: the rest are not asked for
///     (`checksFailed` if both were answers that failed the checks, `deviceStopped` otherwise). Only the model's
///     failures count, and a note the model wrote resets the count, even if it could not be sealed.
///   Any other failure counts, and the batch goes on.
/// - Templates (without `onDevice`, or after the switch): for each group with students left, one
///   `runCloud(NoteTemplateTask)` with `cloudModel` and the roster's names as forbidden texts, so no name goes out,
///   after waiting for the model's turn with `pace` (R4: the app's pacer keeps 4 s between two calls to one model);
///   `fillTemplate` puts each student's name in on this iPhone, saved as `template`. A failed template fails the notes
///   of its group.
/// - Every note counted in `failed` goes in the outcome's `failures`, with its seat and why.
public func writeNotes(
    _ input: NoteBatchInput, onDevice: Bool, client: any ModelClient, cloudModel: String,
    timeoutMs: Double = onDeviceTimeoutMs, online: @Sendable () -> Bool, pace: @Sendable (_ model: String) async -> Void,
    now: @escaping @Sendable () -> Double, progress: @Sendable (_ done: Int, _ total: Int) async -> Void,
    save: @Sendable (NoteDoc) async -> Void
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

    /// Counts the note of `seat`: saved, or failed for `failure` (nil: it could not be sealed).
    func count(_ seat: Int, saved: Bool, failure: TaskError? = nil) async {
        if saved {
            outcome.saved += 1
        } else {
            outcome.failed += 1
            outcome.failures.append(NoteFailure(seat: seat, reason: failure.map(noteFailureReason) ?? "seal_failed"))
        }
        done += 1
        await progress(done, seats.count)
    }

    await progress(0, seats.count)
    var left = onDevice ? [] : seats
    if onDevice {
        var inARow = 0  // the model's failures in a row
        var checksOnly = false  // every failure of the run was an answer that failed the checks
        notes: for (i, seat) in seats.enumerated() {
            if Task.isCancelled { return outcome }
            let note = StudentNoteInput(
                language: ticket.language, studentName: noteName(seat, names: input.names, language: ticket.language),
                facts: noteFacts(input.current, previous: input.previous, seat: seat))
            var result = await runOnDevice(StudentNoteTask.self, client, note, timeoutMs: timeoutMs)
            if Task.isCancelled { return outcome }
            if case .failure(let error) = result, asksNoteAgain(after: error) {
                outcome.retried.append(NoteFailure(seat: seat, reason: noteFailureReason(error)))
                result = await runOnDevice(StudentNoteTask.self, client, note, timeoutMs: timeoutMs)
                if Task.isCancelled { return outcome }
            }
            switch result {
            case .success(let s):
                inARow = 0
                await count(seat, saved: await seal(s.output.text, seat: seat, kind: .personal, source: s.source))
            case .failure(let error):
                inARow += 1
                let answered = error.failure == .badJson || error.failure == .routeViolation
                checksOnly = (inARow == 1 || checksOnly) && answered
                let stop = noteBatchStop(after: error)
                // No model here, or it did not answer the first note (R17d): templates, but only online.
                let noModel = stop == .localUnavailable || (i == 0 && stop == .none && error.failure == .modelError)
                if noModel && online() {
                    outcome.end = .switchedToTemplates
                    left = Array(seats[i...])
                    break notes
                }
                await count(seat, saved: false, failure: error)
                if noModel || stop == .localTimedOut || inARow >= 2 {
                    outcome.end = !noModel && stop == .none && checksOnly ? .checksFailed : .deviceStopped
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
        await pace(cloudModel)
        if Task.isCancelled { return outcome }
        let result = await runCloud(
            NoteTemplateTask.self, client, noteTemplateInput(ticket, group.key), model: cloudModel,
            forbiddenTexts: forbidden)
        if Task.isCancelled { return outcome }
        for seat in groupSeats {
            switch result {
            case .failure(let error):
                await count(seat, saved: false, failure: error)
            case .success(let s):
                let text = fillTemplate(s.output.text, name: noteName(seat, names: input.names, language: ticket.language))
                await count(seat, saved: await seal(text, seat: seat, kind: .template, source: s.source))
            }
        }
    }
    return outcome
}
