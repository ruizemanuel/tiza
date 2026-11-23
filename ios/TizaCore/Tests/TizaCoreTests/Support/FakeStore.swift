import Foundation
@testable import TizaCore

// The in-memory ReadingStore of the reading engine tests, the counterpart of MemoryStore in web/test/engine.test.ts.
// Like Firestore's local cache, it shows every write in the queue at once (unless `lagging`), and it logs what the
// engine did, in order, in `events`. Where a test needs a call that does not end, it parks the engine on a gate of the
// test clock, so the harness knows the engine is waiting there.

let testTicketId = "TCKT0001"
let testDevice = "dev-a"
/// The epoch ms the tests start at.
let T0 = 1_800_000_000_000.0
/// The ticket's question types: the slip's boxes 1…5.
let testTypes: [AnswerType] = [.integer, .integer, .choice, .fraction, .integer]

/// The test ticket: five questions of `testTypes`, in Spanish.
let testTicket = TicketDoc(
    content: TicketContent(
        topic: "t", grade: "g", language: .es,
        questions: testTypes.enumerated().map {
            Question(n: $0.offset + 1, prompt: "p\($0.offset + 1)", type: $0.element, key: "1", acceptEquivalentFractions: false)
        },
        misconceptions: [], errorMap: []),
    classId: "class-1", status: .approved, layoutId: SlipLayout.t1.id, createdAt: T0 - 100_000, approvedAt: T0 - 90_000,
    generatedBy: nil, groupOverrides: [:], demo: false)

/// A slip of the test ticket, as putCapture leaves it: no claim and an empty log of its capture.
func slipDoc(
    _ seat: Int, captureId: String? = nil, claim: SlipClaim? = nil, attempts: SlipAttempts? = nil,
    cropFlags: [Bool]? = nil, cloudRearm: CloudRearm? = nil
) -> SlipDoc {
    let capture = captureId ?? "cap-\(seat)"
    return SlipDoc(
        ticketId: testTicketId, seat: seat, captureId: capture, capturedAt: T0 - 10_000 + Double(seat),
        capturedBy: testDevice, boxCount: testTypes.count, refined: true,
        cropFlags: cropFlags ?? testTypes.map { _ in false }, boxFit: testTypes.map { _ in .box }, sample: false,
        claim: claim, attempts: attempts ?? SlipAttempts(captureId: capture, log: [:], exhaustedBoxes: []),
        cloudRearm: cloudRearm)
}

/// The slip's images. Each one carries its seat, its capture and what it is (`view`, `reversed`, `box3`…), so the
/// scripted client can tell which role reads it.
func imagesOf(_ slip: SlipDoc) -> SlipImagesDoc {
    func tag(_ kind: String) -> Data { Data("\(slip.seat):\(slip.captureId):\(kind)".utf8) }
    return SlipImagesDoc(
        ticketId: slip.ticketId, seat: slip.seat, captureId: slip.captureId, boxesView: tag("view"),
        boxesViewReversed: tag("reversed"), boxes: testTypes.indices.map { tag("box\($0 + 1)") }, deleteAfter: nil)
}

struct SavedAttempts: Sendable {
    let slipId: String
    let captureId: String
    let log: AttemptLog
    let exhaustedBoxes: [Int]
    /// The keys the reading that saved noted.
    let touched: [String]
}

/// `data` with the updates applied as Firestore's updateData applies field paths: each component a map key, creating
/// the maps on the way (and replacing a value that is not a map).
func applying(_ updates: [FieldUpdate], to data: [String: Any]) -> [String: Any] {
    func set(_ path: ArraySlice<String>, _ value: Any, in object: [String: Any]) -> [String: Any] {
        guard let first = path.first else { return object }
        var out = object
        out[first] = path.count == 1 ? value : set(path.dropFirst(), value, in: object[first] as? [String: Any] ?? [:])
        return out
    }
    return updates.reduce(data) { set($1.path[...], $1.value, in: $0) }
}

struct ClaimRecord: Sendable {
    let slipId: String
    let captureId: String
    let result: ClaimResult
    let at: Double
}

struct StoreFailure: Error, CustomStringConvertible {
    let description: String
}

final class FakeStore: ReadingStore, @unchecked Sendable {
    private let lock = NSLock()
    private let deviceId: String
    private var docs: [String: SlipDoc] = [:]
    private var order: [String] = []
    private var imageDocs: [String: SlipImagesDoc] = [:]
    private var visibleBatches: [ReadingBatchDoc] = []
    private var hiddenBatches: [ReadingBatchDoc] = []
    private var hiddenAttempts: [String: SlipAttempts] = [:]
    private var listeners: [Int: @Sendable ([QueueSlip]) -> Void] = [:]
    private var lastListener = 0
    private var _events: [String] = []
    private var _claims: [ClaimRecord] = []
    private var _saves: [SavedAttempts] = []
    private var _lagging = false

    /// Parks every `claim` (before it decides) while set.
    var claimHold: Gate? {
        get { lock.withLock { _claimHold } }
        set { lock.withLock { _claimHold = newValue } }
    }
    /// Parks every `release` while set.
    var releaseHold: Gate? {
        get { lock.withLock { _releaseHold } }
        set { lock.withLock { _releaseHold = newValue } }
    }
    /// The error `release` throws, after it waits.
    var releaseError: StoreFailure? {
        get { lock.withLock { _releaseError } }
        set { lock.withLock { _releaseError = newValue } }
    }
    /// The result `claim` gives a slip instead of deciding it; nil decides as claimDecision does.
    var forcedClaim: (@Sendable (String) -> ClaimResult?)? {
        get { lock.withLock { _forcedClaim } }
        set { lock.withLock { _forcedClaim = newValue } }
    }
    /// Called after a batch is appended and shown, the way a listener of the queue would see it.
    var onAppend: (@Sendable (ReadingBatchDoc) -> Void)? {
        get { lock.withLock { _onAppend } }
        set { lock.withLock { _onAppend = newValue } }
    }
    /// Called when a claim gets past its hold, before it decides.
    var onClaim: (@Sendable (String) -> Void)? {
        get { lock.withLock { _onClaim } }
        set { lock.withLock { _onClaim = newValue } }
    }
    /// Called when the engine loads a slip's images, before they are given.
    var onLoadImages: (@Sendable (String) -> Void)? {
        get { lock.withLock { _onLoadImages } }
        set { lock.withLock { _onLoadImages = newValue } }
    }
    private var _claimHold: Gate?
    private var _releaseHold: Gate?
    private var _releaseError: StoreFailure?
    private var _forcedClaim: (@Sendable (String) -> ClaimResult?)?
    private var _onAppend: (@Sendable (ReadingBatchDoc) -> Void)?
    private var _onClaim: (@Sendable (String) -> Void)?
    private var _onLoadImages: (@Sendable (String) -> Void)?

    init(deviceId: String = testDevice) {
        self.deviceId = deviceId
    }

    // MARK: - What a test reads

    var events: [String] { lock.withLock { _events } }
    var claims: [ClaimRecord] { lock.withLock { _claims } }
    var saves: [SavedAttempts] { lock.withLock { _saves } }
    /// Every batch appended, also the ones a lagging queue does not show yet.
    var batches: [ReadingBatchDoc] { lock.withLock { visibleBatches + hiddenBatches } }

    func doc(_ id: String) -> SlipDoc? {
        lock.withLock { docs[id] }
    }

    /// The queue as the engine sees it now.
    func queue() -> [QueueSlip] {
        lock.withLock { snapshot() }
    }

    func slip(_ id: String) -> QueueSlip? {
        queue().first { $0.id == id }
    }

    // MARK: - What a test changes

    /// Adds a slip (and its images, or none) and returns its id, `{ticketId}-{seat}`.
    @discardableResult
    func add(_ slip: SlipDoc, images: SlipImagesDoc?? = .none) -> String {
        let id = "\(slip.ticketId)-\(slip.seat)"
        mutate {
            if docs[id] == nil { order.append(id) }
            docs[id] = slip
            switch images {
            case .none: imageDocs[id] = imagesOf(slip)
            case .some(let given): imageDocs[id] = given
            }
        }
        return id
    }

    /// A new capture, as putCapture writes it: no claim, an empty log of the new capture and its images.
    func recapture(_ id: String, _ captureId: String) {
        mutate {
            guard var slip = docs[id] else { return }
            slip.captureId = captureId
            slip.claim = nil
            slip.attempts = SlipAttempts(captureId: captureId, log: [:], exhaustedBoxes: [])
            docs[id] = slip
            imageDocs[id] = imagesOf(slip)
        }
    }

    func update(_ id: String, _ change: (inout SlipDoc) -> Void) {
        mutate {
            guard var slip = docs[id] else { return }
            change(&slip)
            docs[id] = slip
        }
    }

    func setImages(_ id: String, _ images: SlipImagesDoc?) {
        lock.withLock { imageDocs[id] = images }
    }

    /// Adds batches written by another device, without telling the listeners (as data already there at start).
    func preload(_ batches: [ReadingBatchDoc]) {
        lock.withLock { visibleBatches += batches }
    }

    /// While on, the queue does not show the batches nor the logs this device writes (`append`, `saveAttempts`): a
    /// listener that lags behind the writes. `catchUp()` shows them.
    var lagging: Bool {
        get { lock.withLock { _lagging } }
        set { lock.withLock { _lagging = newValue } }
    }

    func catchUp() {
        mutate {
            visibleBatches += hiddenBatches
            hiddenBatches = []
            for (id, attempts) in hiddenAttempts { docs[id]?.attempts = attempts }
            hiddenAttempts = [:]
        }
    }

    /// Appends a batch from outside the engine (another device), as `append` does.
    func appendFromElsewhere(_ batch: ReadingBatchDoc) {
        record("append \(batch.seat) \(roles(batch))")
        mutate { visibleBatches.append(batch) }
    }

    // MARK: - ReadingStore

    func subscribeQueue(_ onChange: @escaping @Sendable ([QueueSlip]) -> Void) -> @Sendable () -> Void {
        let (id, slips) = lock.withLock {
            lastListener += 1
            listeners[lastListener] = onChange
            return (lastListener, snapshot())
        }
        onChange(slips)
        return { [weak self] in
            guard let self else { return }
            self.lock.withLock { _ = self.listeners.removeValue(forKey: id) }
        }
    }

    func loadImages(slipId: String, captureId: String) async throws -> SlipImagesDoc? {
        onLoadImages?(slipId)
        return lock.withLock {
            guard let images = imageDocs[slipId], images.captureId == captureId else { return nil }
            return images
        }
    }

    func claim(slipId: String, captureId: String, now: Double) async throws -> ClaimResult {
        record("claim \(slipId)")
        if let hold = claimHold { await hold.wait() }
        onClaim?(slipId)
        let forced = forcedClaim?(slipId)
        let result: ClaimResult = lock.withLock {
            let result: ClaimResult
            if let forced {
                result = forced
            } else if let slip = docs[slipId] {
                switch claimDecision(slip, captureId: captureId, deviceId: deviceId, now: now) {
                case .claim: result = .claimed
                case .taken: result = .taken
                case .stale: result = .stale
                }
            } else {
                result = .stale
            }
            _claims.append(ClaimRecord(slipId: slipId, captureId: captureId, result: result, at: now))
            return result
        }
        if result == .claimed { update(slipId) { $0.claim = SlipClaim(deviceId: deviceId, until: now + leaseMs) } }
        return result
    }

    func renew(slipId: String, now: Double) async throws {
        record("renew \(slipId)")
        if doc(slipId)?.claim?.deviceId == deviceId {
            update(slipId) { $0.claim = SlipClaim(deviceId: deviceId, until: now + leaseMs) }
        }
    }

    func release(slipId: String) async throws {
        record("release \(slipId)")
        if let hold = releaseHold { await hold.wait() }
        if let error = releaseError { throw error }
        if doc(slipId)?.claim?.deviceId == deviceId { update(slipId) { $0.claim = nil } }
    }

    func append(_ batch: ReadingBatchDoc) async throws {
        record("append \(batch.seat) \(roles(batch))")
        mutate {
            if _lagging { hiddenBatches.append(batch) } else { visibleBatches.append(batch) }
        }
        onAppend?(batch)
    }

    /// Writes as the app's store does: SlipDoc.attemptsSave on what the cache shows (this device's writes included,
    /// even while the queue lags), so a key another device noted meanwhile stays.
    func saveAttempts(
        slipId: String, captureId: String, log: AttemptLog, exhaustedBoxes: [Int], touched: [String]
    ) async throws {
        record("save \(slipId)")
        let attempts = SlipAttempts(captureId: captureId, log: log, exhaustedBoxes: exhaustedBoxes)
        mutate {
            _saves.append(
                SavedAttempts(
                    slipId: slipId, captureId: captureId, log: log, exhaustedBoxes: exhaustedBoxes, touched: touched))
            var cached = docs[slipId]
            if let hidden = hiddenAttempts[slipId] { cached?.attempts = hidden }
            let data = cached.map { $0.data() }
            let written = data.flatMap {
                SlipDoc(data: applying(SlipDoc.attemptsSave(cached: $0, attempts, touched: touched), to: $0))
            }?.attempts ?? attempts
            if _lagging { hiddenAttempts[slipId] = written } else { docs[slipId]?.attempts = written }
        }
    }

    // MARK: - Inside

    func record(_ event: String) {
        lock.withLock { _events.append(event) }
    }

    private func roles(_ batch: ReadingBatchDoc) -> String {
        var seen: [String] = []
        for r in batch.readings where !seen.contains(r.reading.readerId.rawValue) { seen.append(r.reading.readerId.rawValue) }
        return seen.joined(separator: ",")
    }

    /// The queue: every slip with the visible batches of its current capture. Called with the lock held.
    private func snapshot() -> [QueueSlip] {
        order.compactMap { id in docs[id].map { queueSlip(id: id, slip: $0, ticket: testTicket, batches: visibleBatches) } }
    }

    /// Changes the data and tells every listener, outside the lock, as Firestore's cache does on a local write.
    private func mutate(_ change: () -> Void) {
        let (slips, targets): ([QueueSlip], [@Sendable ([QueueSlip]) -> Void]) = lock.withLock {
            change()
            return (snapshot(), Array(listeners.values))
        }
        for target in targets { target(slips) }
    }
}
