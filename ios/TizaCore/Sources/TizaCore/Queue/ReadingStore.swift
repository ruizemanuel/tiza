// Port of web/src/reading/store.ts: a slip as the reading queue sees it, and what the engine needs from the data.
// Task 13 implements ReadingStore over Firestore; the tests, in memory.

/// A slip of the reading queue: the document, the types of its boxes (1…n) and the readings of its current capture.
public struct QueueSlip: Sendable {
    public var id: String
    public var slip: SlipDoc
    /// Box i is question i + 1.
    public var types: [AnswerType]
    public var language: ClassLanguage
    /// Only the current capture's.
    public var readings: [BoxReading]

    public init(id: String, slip: SlipDoc, types: [AnswerType], language: ClassLanguage, readings: [BoxReading]) {
        self.id = id
        self.slip = slip
        self.types = types
        self.language = language
        self.readings = readings
    }
}

/// The slip as the queue sees it: the types in the order of the ticket's questions, the ticket's language and the
/// readings of the batches of its current capture (same ticket, seat and capture), with their box, in batch order.
public func queueSlip(id: String, slip: SlipDoc, ticket: TicketDoc, batches: [ReadingBatchDoc]) -> QueueSlip {
    let types = ticket.content.questions.sorted { $0.n < $1.n }.map(\.type)
    let readings = batches.filter {
        codeUnitEqual($0.ticketId, slip.ticketId) && $0.seat == slip.seat && codeUnitEqual($0.captureId, slip.captureId)
    }.flatMap(\.readings)
    return QueueSlip(id: id, slip: slip, types: types, language: ticket.content.language, readings: readings)
}

/// What `claim` gives, as the web's claimSlip: `offline` when the transaction cannot reach the server.
public enum ClaimResult: String, Sendable {
    case claimed, taken, stale, offline
}

/// How long a claim lasts.
public let leaseMs: Double = 120_000
/// How often the engine renews the claim of the slip it is reading.
public let renewMs: Double = 30_000
/// How long the engine waits for a claim's transaction. On the iPhone, if it does not end, or answers `offline`, the
/// engine does not read the slip (it would be a cloud call without a claim) and probes the connection (plan D6): if the
/// probe does not get there the session goes offline; if it does, the engine tries again in `unclaimedRetryMs`.
public let claimTimeoutMs: Double = 20_000
/// How soon the engine claims again a slip whose claim answered `offline` or did not end in time while it was online,
/// and the probe then got there: soon enough that a capture whose own write lands just after the wait is read within
/// seconds; and since every claim is itself bounded by `claimTimeoutMs`, never a tight loop.
public let unclaimedRetryMs: Double = 5_000

/// What the engine needs from the data.
///
/// - `subscribeQueue` tells at once, and on every change, the slips of the user's approved tickets, this device's
///   changes included (Firestore's local cache shows them before the server acknowledges them). It may call back on
///   any thread; the call must not wait on the engine.
/// - The writes (`append`, `saveAttempts`) are done once in the local cache: offline they do not wait for the server.
///   `saveAttempts` gets the whole log and, in `touched`, the keys the reading that saves it noted: the ones it writes
///   when it can write per key (SlipDoc.attemptsSave), as the web's store since 4bb919e.
/// - `claim` gives what the web's claimSlip gives; `renew` extends the claim taken with `claim` and `release` drops it.
public protocol ReadingStore: Sendable {
    func subscribeQueue(_ onChange: @escaping @Sendable ([QueueSlip]) -> Void) -> @Sendable () -> Void
    func loadImages(slipId: String, captureId: String) async throws -> SlipImagesDoc?
    func claim(slipId: String, captureId: String, now: Double) async throws -> ClaimResult
    func renew(slipId: String, now: Double) async throws
    func release(slipId: String) async throws
    func append(_ batch: ReadingBatchDoc) async throws
    func saveAttempts(
        slipId: String, captureId: String, log: AttemptLog, exhaustedBoxes: [Int], touched: [String]
    ) async throws
}
