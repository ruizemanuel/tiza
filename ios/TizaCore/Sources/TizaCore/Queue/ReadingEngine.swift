import Foundation
import os

// Port of web/src/reading/engine.ts: this device's reading engine (spec §6.4), one slip at a time, from the queue of
// slips of the approved tickets. On the iPhone the only recipe is the cloud one (plan D5), and there is no demo, no
// daily cap and no recorded reading.
//
// Each round looks at the queue's last snapshot, plans every slip (chooseRecipe and planSlip) and reads the one of
// earliest capture that has calls to make and is not skipped: it claims it (online), loads its images and makes the
// plan's calls in order. Each success leaves a batch of readings; each attempt, good or bad, goes in the log, which is
// saved when the slip ends. With nothing to do, it sleeps until the next retry or the end of a skip, a `poke()` or a
// new snapshot of the queue.
//
// "Read now in the cloud" leaves on the slip a mark that re-arms, once, its exhausted cloud keys: the engine applies it
// before planning (Rearm.swift).
//
// The queue may take a while to show what this device just wrote. So the engine remembers the readings and the log
// it wrote of each capture and adds them to the queue's snapshot: it never plans again a call it already made.
//
// Concurrency: the engine is an actor; its state changes only on it, between awaits, as the web's between microtasks.
// Its background work (the round loop, renewing and releasing the claim, the claim's deadline, the idle timer) runs in
// tasks it starts itself; none of them is awaited by another, so a call that never returns holds only its own task.
// The queue's snapshots and the wake-ups go through EngineActivity, a lock, because the store calls back from any
// thread and must not wait on the actor.

/// The time of the engine: epoch milliseconds, and sleeps.
public protocol EngineClock: Sendable {
    /// Epoch milliseconds.
    func now() -> Double
    /// Waits `ms` milliseconds; it returns early, without throwing, if the task is cancelled.
    func sleep(ms: Double) async
}

public struct EngineProgress: Equatable, Sendable {
    /// The slip just read; nil when the engine is left with nothing to do.
    public var slipId: String?
    /// Slips of the queue to which this device can no longer add anything.
    public var done: Int
    /// Slips of the queue.
    public var total: Int
    /// The recipe `slipId` was read with.
    public var recipe: RecipeDecision?

    public init(slipId: String?, done: Int, total: Int, recipe: RecipeDecision?) {
        self.slipId = slipId
        self.done = done
        self.total = total
        self.recipe = recipe
    }
}

public struct EngineDeps: Sendable {
    public var store: any ReadingStore
    public var client: any ModelClient
    public var clock: any EngineClock
    public var deviceId: String
    public var config: @Sendable () -> TizaConfig
    /// `online` is the session's connection: it turns false when `confirmUnreachable` gives true. The engine sets
    /// `forceCloud` itself, from `forceCloud(slipId)`.
    public var routing: @Sendable () -> RoutingInput
    /// "Read now in the cloud" for the slip.
    public var forceCloud: @Sendable (String) -> Bool
    /// A cloud call failed with what looks like a network error (`isNetworkFailure`), or a claim answered `offline`
    /// while the session was online (Firestore `unavailable`, or no answer in time): the session probes the origin.
    /// true if it does not get there (the session goes offline); false if it does, and then the failure is one more.
    public var confirmUnreachable: @Sendable () async -> Bool
    /// A cloud call answered: there is a connection.
    public var onReached: @Sendable () -> Void
    public var onProgress: @Sendable (EngineProgress) -> Void
    /// The turns of the models (R4). The app passes one that lives as long as it does, so the 4 s between two calls to
    /// a model hold across engines (an engine runs once, and the app makes a new one after the background); nil, the
    /// engine's own.
    public var pacer: Pacer?

    public init(
        store: any ReadingStore, client: any ModelClient, clock: any EngineClock, deviceId: String,
        config: @escaping @Sendable () -> TizaConfig, routing: @escaping @Sendable () -> RoutingInput,
        forceCloud: @escaping @Sendable (String) -> Bool, confirmUnreachable: @escaping @Sendable () async -> Bool,
        onReached: @escaping @Sendable () -> Void, onProgress: @escaping @Sendable (EngineProgress) -> Void,
        pacer: Pacer? = nil
    ) {
        self.store = store
        self.client = client
        self.clock = clock
        self.deviceId = deviceId
        self.config = config
        self.routing = routing
        self.forceCloud = forceCloud
        self.confirmUnreachable = confirmUnreachable
        self.onReached = onReached
        self.onProgress = onProgress
        self.pacer = pacer
    }
}

private let engineLog = Logger(subsystem: "app.tiza", category: "reading-engine")

/// What this device wrote of a capture: the queue may not show it yet.
private final class Written {
    let captureId: String
    var readings: [BoxReading] = []
    var log: AttemptLog = [:]

    init(captureId: String) {
        self.captureId = captureId
    }
}

/// A slip of the last snapshot, planned.
private struct Slot {
    /// The queue's slip.
    let source: QueueSlip
    /// With what this device wrote and the queue does not show yet.
    let q: QueueSlip
    let decision: RecipeDecision
    /// Only the cloud views (D5), and none if the slip already has a recorded reading.
    let calls: [PlannedCall]
    let wakeAt: Double?
    let done: Bool
}

/// A skip: until a time, or while the slip does not change (its claim aside, which this same device changes).
private enum Skip {
    case until(Double)
    case unchanged(Data)
}

/// `network`: the failure is the network's (the call did not reach the server), not the model's.
private enum Outcome {
    case ok([BoxReading])
    case failed(String, network: Bool)
}

/// A reading by the web's readingKey: box, role, model, source, time, text and mark, strings by code units.
private struct ReadingKey: Hashable {
    let box: Int
    let readerId: ReaderRole
    let model: [UInt16]
    let source: InferenceSource
    let at: Double
    let raw: [UInt16]
    let illegible: Bool

    init(_ r: BoxReading) {
        box = r.box
        readerId = r.reading.readerId
        model = Array(r.reading.model.utf16)
        source = r.reading.source
        at = r.reading.at
        raw = Array(r.reading.raw.utf16)
        illegible = r.reading.illegible
    }
}

private func isView(_ role: ReaderRole) -> Bool {
    role == .cloudBoxesView || role == .cloudBoxesViewReversed
}

/// What counts as a change of the slip for a skip: everything but the claim. The slip's fields as JSON with sorted
/// keys, so strings compare by their scalars, never by canonical equivalence. A slip read from Firestore always
/// serializes (its decoders take only finite numbers). One that did not would make JSONSerialization raise an
/// Objective-C exception, which `try?` cannot catch, so it is checked first and counts as unchanged, which `poke()`
/// clears.
private func changeKey(_ q: QueueSlip) -> Data {
    var data = q.slip.data()
    data["claim"] = NSNull()
    let object: [Any] = [data, q.readings.count]
    guard JSONSerialization.isValidJSONObject(object) else { return Data() }
    return (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
}

/// By key, the attempt with more calls (on a tie, this device's).
private func mergeLogs(_ stored: AttemptLog, _ mine: AttemptLog) -> AttemptLog {
    var out = stored
    for (key, entry) in mine where out[key].map({ entry.count >= $0.count }) ?? true { out[key] = entry }
    return out
}

/// The slip with other readings and another log of its current capture.
private func withState(_ q: QueueSlip, _ readings: [BoxReading], _ log: AttemptLog) -> QueueSlip {
    var out = q
    out.readings = readings
    out.slip.attempts = SlipAttempts(
        captureId: q.slip.captureId, log: log, exhaustedBoxes: storedAttempts(q.slip).exhaustedBoxes)
    return out
}

private func byCapture(_ a: Slot, _ b: Slot) -> Bool {
    let (x, y) = (a.source.slip.capturedAt, b.source.slip.capturedAt)
    return x != y ? x < y : codeUnitLess(a.source.id, b.source.id)
}

private func sameProgress(_ a: EngineProgress, _ b: EngineProgress) -> Bool {
    let sameSlip =
        switch (a.slipId, b.slipId) {
        case (nil, nil): true
        case (let x?, let y?): codeUnitEqual(x, y)
        default: false
        }
    return sameSlip && a.done == b.done && a.total == b.total && a.recipe == b.recipe
}

public actor ReadingEngine {
    private let deps: EngineDeps
    private let pacer: Pacer
    /// The queue's last snapshot and the wake-ups; it also counts the engine's tasks and waits, which only the tests
    /// read, to know when the engine has nothing left to do before the clock moves.
    nonisolated let activity = EngineActivity()
    private var started = false
    private var stopped = false
    private var unsubscribe: (@Sendable () -> Void)?
    private var skips: [String: Skip] = [:]
    private var written: [String: Written] = [:]
    private var images: [String: (captureId: String, toRead: SlipToRead)] = [:]
    /// Slips whose claim is being released in the background.
    private var releasing: Set<String> = []
    /// Slips whose claim transaction has not ended, also after the engine stopped waiting for it: they are not
    /// claimed again meanwhile, so a late claim is released alone (claimEnded).
    private var claimsInFlight: Set<String> = []
    private var lastProgress: EngineProgress?

    public init(_ deps: EngineDeps) {
        self.deps = deps
        pacer = deps.pacer ?? Pacer(clock: deps.clock)
    }

    /// Subscribes to the queue and starts reading. An engine runs once: after `stop()` it does not start again.
    public func start() {
        guard !started, !stopped else { return }
        started = true
        let activity = activity
        unsubscribe = deps.store.subscribeQueue { activity.publish($0) }
        spawn { await self.loop() }
    }

    /// Stops reading: it makes no more calls and writes nothing more, also of a slip it was reading, whose claim it
    /// still releases.
    public func stop() {
        guard !stopped else { return }
        stopped = true
        unsubscribe?()
        unsubscribe = nil
        activity.wake()
    }

    /// Looks at the queue again. Something outside changed (connection, settings): the slips skipped for their images
    /// or capture are tried again.
    public func poke() {
        skips = skips.filter {
            if case .unchanged = $0.value { false } else { true }
        }
        activity.wake()
    }

    // MARK: - Planning

    /// Integer epoch ms, as the web's `Date.now()`: every time the engine writes or plans with.
    private func epochMs() -> Double {
        deps.clock.now().rounded()
    }

    private func current(_ id: String) -> QueueSlip? {
        activity.latest.first { codeUnitEqual($0.id, id) }
    }

    /// The recipe and the plan look at the same thing: the project's switch also turns off `routing()`'s cloud.
    private func routingNow() -> RoutingInput {
        var r = deps.routing()
        r.cloudImagesEnabled = r.cloudImagesEnabled && deps.config().cloudImagesEnabled
        return r
    }

    /// Whether an image may go to the cloud now: online, with the preference and the configuration of the moment.
    private func cloudAllowed() -> Bool {
        let r = routingNow()
        return r.online && imagesToCloud(preference: r.preference, cloudImagesEnabled: r.cloudImagesEnabled)
    }

    /// The slip with what this device wrote of its current capture and the mark of "Read now in the cloud" applied
    /// (Rearm.swift). The mark goes to each log before they are merged: otherwise one's exhausted attempt would win on
    /// its count.
    private func withWritten(_ q: QueueSlip) -> QueueSlip {
        let captureId = q.slip.captureId
        let rearm = q.slip.cloudRearm
        let armed = applyCloudRearm(storedAttempts(q.slip).log, rearm, captureId: captureId)
        guard let mine = written[q.id], codeUnitEqual(mine.captureId, captureId) else {
            return withState(q, q.readings, armed)
        }
        let seen = Set(q.readings.map(ReadingKey.init))
        let readings = q.readings + mine.readings.filter { !seen.contains(ReadingKey($0)) }
        return withState(q, readings, mergeLogs(armed, applyCloudRearm(mine.log, rearm, captureId: captureId)))
    }

    /// The plan of a slip of the queue, with the configuration and the connection of the moment. A settled slip
    /// (readingOpen false: every box accepted, blank, arbitrated, reviewed, or to review for something another reading
    /// does not change) has no calls with any recipe nor with "Read now in the cloud" (task 18, F3). A new capture has
    /// no readings, so it is read.
    private func planOne(_ source: QueueSlip, _ now: Double) -> Slot {
        let cfg = deps.config()
        let routing = routingNow()
        let q = withWritten(source)
        var input = routing
        input.forceCloud = deps.forceCloud(source.id)
        let decision = chooseRecipe(input)
        if !readingOpen(q) { return Slot(source: source, q: q, decision: decision, calls: [], wakeAt: nil, done: true) }
        let policy = ConsensusPolicy(arbiterAutoAccept: cfg.arbiterAutoAccept)
        let (states, plan) = slipStates(
            q, decision: decision, lists: cfg.models, policy: policy, online: routing.online, now: now)
        // D5: with deviceCanReadLocal false no `nano:` role nor the arbiter is ever planned; if one were, it is dropped
        // without an attempt.
        let views = plan.calls.filter { isView($0.role) }
        if views.count != plan.calls.count {
            assertionFailure("the iPhone reads only the cloud views (plan D5), not \(plan.calls.map(\.role.rawValue))")
        }
        // A slip with a recorded reading (the web's demo) does not go back to the cloud.
        let recorded = q.readings.contains { $0.reading.source == .recorded }
        let calls = recorded ? [] : views
        let done = calls.isEmpty && plan.wakeAt == nil && !states.contains { $0.status == .pending }
        return Slot(source: source, q: q, decision: decision, calls: calls, wakeAt: plan.wakeAt, done: done)
    }

    private func survey(_ now: Double) -> [Slot] {
        let slots = activity.latest.map { planOne($0, now) }
        var live: [String: Slot] = [:]
        for slot in slots { live[slot.source.id] = slot }
        // What this device wrote of slips no longer in the queue, or of another capture, is forgotten; the images too,
        // and also once the slip is done.
        func inQueue(_ id: String, _ captureId: String) -> Bool {
            live[id].map { codeUnitEqual($0.source.slip.captureId, captureId) } ?? false
        }
        for (id, mine) in written where !inQueue(id, mine.captureId) { written[id] = nil }
        for (id, cached) in images where !inQueue(id, cached.captureId) || live[id]?.done == true { images[id] = nil }
        for id in skips.keys where live[id] == nil { skips[id] = nil }
        return slots
    }

    private func skipped(_ slot: Slot, _ now: Double) -> Bool {
        guard let skip = skips[slot.source.id] else { return false }
        let holds =
            switch skip {
            case .until(let until): until > now
            case .unchanged(let key): key == changeKey(slot.source)
            }
        if !holds { skips[slot.source.id] = nil }
        return holds
    }

    private func report(_ slipId: String?, _ recipe: RecipeDecision?, always: Bool) {
        let slots = survey(epochMs())
        let p = EngineProgress(slipId: slipId, done: slots.filter(\.done).count, total: slots.count, recipe: recipe)
        if !always, let last = lastProgress, sameProgress(last, p) { return }
        lastProgress = p
        deps.onProgress(p)
    }

    // MARK: - The claim

    /// The claim, or `offline` if the transaction does not end within claimTimeoutMs: the engine waits for it no
    /// longer and does not read the slip (attempt). Unlike the web's, a claim the transaction takes later is released
    /// (claimEnded): the slip is not claimed again while its transaction runs, and the store releases only the claim it
    /// wrote (round 1's token), so a newer claim of this device is never dropped.
    private func claimWithin(_ id: String, _ captureId: String) async throws -> ClaimResult {
        let latch = Latch<Result<ClaimResult, any Error>>(activity)
        let (store, clock, now) = (deps.store, deps.clock, epochMs())
        claimsInFlight.insert(id)
        spawn {
            let result: Result<ClaimResult, any Error>
            do {
                result = .success(try await store.claim(slipId: id, captureId: captureId, now: now))
            } catch {
                result = .failure(error)
            }
            let delivered = latch.finish(result)
            await self.claimEnded(id, result, delivered: delivered)
        }
        let deadline = spawn {
            await clock.sleep(ms: claimTimeoutMs)
            if !Task.isCancelled { latch.finish(.success(.offline)) }
        }
        let result = await latch.wait()
        deadline.cancel()
        return try result.get()
    }

    /// A claim transaction ended. If the engine had stopped waiting for it (`delivered` false) and it took the claim,
    /// the claim is released, as one the engine read without. Either way the slip may be claimed again.
    private func claimEnded(_ id: String, _ result: Result<ClaimResult, any Error>, delivered: Bool) {
        claimsInFlight.remove(id)
        guard !delivered else { return }
        if case .success(.claimed) = result { releaseInBackground(id) }
        activity.wake()
    }

    /// Renews the claim every renewMs until its task is cancelled or the engine stops.
    private func keepClaim(_ id: String) -> Task<Void, Never> {
        spawn { await self.renewLoop(id) }
    }

    private func renewLoop(_ id: String) async {
        while true {
            await deps.clock.sleep(ms: renewMs)
            if Task.isCancelled || stopped { return }
            do {
                try await deps.store.renew(slipId: id, now: epochMs())
            } catch {
                engineLog.error("could not renew the claim of \(id, privacy: .public): \(String(describing: error))")
            }
        }
    }

    /// Releases the claim without the engine waiting: the next slip starts at once (task 18, F4). Meanwhile this slip
    /// is not claimed again, because a new claim of this device could be released by this one. When it ends, well or
    /// not, the engine looks at the queue again; a failure goes to the log.
    private func releaseInBackground(_ id: String) {
        releasing.insert(id)
        spawn { await self.release(id) }
    }

    private func release(_ id: String) async {
        do {
            try await deps.store.release(slipId: id)
        } catch {
            engineLog.error("could not release \(id, privacy: .public): \(String(describing: error))")
        }
        releasing.remove(id)
        activity.wake()
    }

    // MARK: - Reading

    /// The capture's images, cached by capture; nil if they do not load.
    private func imagesFor(_ q: QueueSlip) async throws -> SlipToRead? {
        let captureId = q.slip.captureId
        if let cached = images[q.id], codeUnitEqual(cached.captureId, captureId) { return cached.toRead }
        guard let doc = try await deps.store.loadImages(slipId: q.id, captureId: captureId),
            codeUnitEqual(doc.captureId, captureId)
        else { return nil }
        let toRead = try slipToRead(doc, types: q.types, language: q.language)
        images[q.id] = (captureId, toRead)
        return toRead
    }

    private func invoke(_ call: PlannedCall, _ toRead: SlipToRead) async -> Outcome {
        let clock = deps.clock
        let run = await readView(deps.client, role: call.role, slip: toRead, model: call.model) { clock.now().rounded() }
        if let failure = run.failures.first {
            return .failed(failure.failure, network: failure.error.map(isNetworkFailure) ?? false)
        }
        // A batch's readings in box order: the role's answer order is not kept (RoleRun is by box).
        return .ok(run.readings.sorted { $0.key < $1.key }.map { BoxReading(reading: $0.value, box: $0.key) })
    }

    /// Makes the calls of the slip's plan and saves the log. With another capture in the queue, or with the engine
    /// stopped, it gives up without writing anything more: after stop() the queue no longer tells, so it could not
    /// know whether the capture changed.
    private func readNow(_ slot: Slot, _ toRead: SlipToRead) async throws {
        let q = slot.q
        let id = q.id
        let (ticketId, seat, captureId) = (q.slip.ticketId, q.slip.seat, q.slip.captureId)
        let remembered: Written
        if let mine = written[id], codeUnitEqual(mine.captureId, captureId) {
            remembered = mine
        } else {
            remembered = Written(captureId: captureId)
            written[id] = remembered
        }
        var log = storedAttempts(q.slip).log
        // The keys this reading notes: saveAttempts writes only those, and so does not overwrite the ones another
        // reader of the capture noted meanwhile (the web's `touched`, 4bb919e).
        var touched: [String] = []
        func note(_ key: String, _ outcome: AttemptOutcome, _ model: String) {
            log = recordAttempt(log, key: key, outcome: outcome, model: model, now: epochMs())
            remembered.log = log
            if !codeUnitContains(touched, key) { touched.append(key) }
        }
        var readings = q.readings
        func abandoned() -> Bool {
            stopped || !(current(id).map { codeUnitEqual($0.slip.captureId, captureId) } ?? false)
        }

        calls: for call in slot.calls {
            if abandoned() { return }
            // The teacher may have moved to "Only my devices", or the switch went off: the slip is left unrecorded.
            if !cloudAllowed() { break }
            await pacer.wait(for: call.model)
            if abandoned() { return }
            if !cloudAllowed() { break }
            let outcome = await invoke(call, toRead)
            if abandoned() { return }

            let key = attemptKey(call.role)
            switch outcome {
            case .ok(let got):
                deps.onReached()
                if !got.isEmpty {
                    let batch = ReadingBatchDoc(
                        ticketId: ticketId, seat: seat, captureId: captureId, deviceId: deps.deviceId, readings: got)
                    try await deps.store.append(batch)
                    remembered.readings += got
                    readings += got
                    if abandoned() { return }
                }
                note(key, .ok, call.model)
            case .failed(let failure, let network):
                if network {
                    // It looks like the network: if the probe does not reach the origin either, the call did not reach
                    // the server. It is not an attempt, spends no retry nor counts as a failed call, and the session
                    // goes offline (routing().online turns false): the engine stops planning the cloud until it is
                    // back. If the probe gets there, it is one failure more (a blocked endpoint) and is noted, so it
                    // can run out.
                    let offline = await deps.confirmUnreachable()
                    if abandoned() { return }
                    if offline { break calls }
                }
                note(key, .failed(failure), call.model)
            }
        }

        if abandoned() { return }
        let cfg = deps.config()
        let last = slipStates(
            withState(q, readings, log), decision: slot.decision, lists: cfg.models,
            policy: ConsensusPolicy(arbiterAutoAccept: cfg.arbiterAutoAccept), online: routingNow().online,
            now: epochMs())
        try await deps.store.saveAttempts(
            slipId: id, captureId: captureId, log: log, exhaustedBoxes: last.plan.exhaustedBoxes, touched: touched)
    }

    /// Claims, loads and reads the slip. false if it was skipped (another device's claim, an old capture, images that
    /// do not load, an error).
    private func attempt(_ slot: Slot) async -> Bool {
        let id = slot.source.id
        let captureId = slot.source.slip.captureId
        // Every call the iPhone plans is a cloud call (D5), and it makes one only for a capture it has claimed: reading
        // unclaimed would read a capture another device may claim and read too (task 13, fix rounds 3 and 4). The web
        // reads without a claim, for its local recipe.
        let cloud = slot.calls.contains { isView($0.role) }
        var claimed = false
        var lease: Task<Void, Never>?
        defer {
            lease?.cancel()
            if claimed { releaseInBackground(id) }
        }
        do {
            if deps.routing().online {
                switch try await claimWithin(id, captureId) {
                case .taken:
                    let now = epochMs()
                    let theirs = current(id)?.slip.claim.flatMap {
                        !codeUnitEqual($0.deviceId, deps.deviceId) && $0.until > now ? $0.until : nil
                    }
                    skips[id] = .until(theirs ?? now + leaseMs)
                    return false
                case .stale:
                    skips[id] = .unchanged(changeKey(slot.source))
                    return false
                case .claimed:
                    claimed = true
                    lease = keepClaim(id)
                case .offline:
                    // Online, but without a claim, and so not read now: the transaction did not reach the server
                    // (`unavailable`), it did not end within claimTimeoutMs, or the slip's own capture had not reached
                    // the server in time. Each is what plan D6 calls a failure that looks like the network (Firestore
                    // `unavailable`, or a timeout), so the session probes the origin, as after a cloud call that fails
                    // that way. If the probe does not get there, the session is offline (routing().online stays false
                    // until it is back): the engine plans no cloud, claims nothing and notes nothing meanwhile, and the
                    // page says so. If it gets there, it is one failure more: the slip is claimed again in
                    // unclaimedRetryMs.
                    if cloud {
                        // A stopped engine (the app went to the background, and its lease answered `offline`) does
                        // not probe: a failed probe would leave a false "No connection" for the next engine.
                        if stopped { return false }
                        if await deps.confirmUnreachable() { return false }
                        skips[id] = .until(epochMs() + unclaimedRetryMs)
                        return false
                    }
                }
            } else if cloud {
                // The session went offline after this round's plan, made online. Without a claim the slip is not read:
                // the connection could be back by a call's turn (readNow checks cloudAllowed() per call), and that call
                // would be one without a claim. The next round plans it with the connection of then.
                return false
            }
            if stopped { return false }
            let toRead = try await imagesFor(slot.q)
            if stopped { return false }
            guard let toRead else {
                skips[id] = .unchanged(changeKey(slot.source))
                return false
            }
            // While the claim went to the server more of the slip may have arrived (its readings, if the queue was
            // loading): it is read with the queue's plan of now. With another capture or no calls left, it is released
            // and the engine goes on.
            guard let source = current(id), codeUnitEqual(source.slip.captureId, captureId) else { return false }
            let fresh = planOne(source, epochMs())
            if fresh.calls.isEmpty { return false }
            try await readNow(fresh, toRead)
            return true
        } catch {
            engineLog.error("the slip \(id, privacy: .public) failed: \(String(describing: error))")
            skips[id] = .unchanged(changeKey(slot.source))
            return false
        }
    }

    // MARK: - The loop

    private func nextDeadline(_ slots: [Slot]) -> Double? {
        let now = epochMs()
        var times = slots.compactMap(\.wakeAt).filter { $0 > now }
        for case .until(let until) in skips.values where until > now { times.append(until) }
        return times.min().map { $0 - now }
    }

    /// Waits for a new snapshot, a poke or `stop()` (unless one came since `seen`), or `ms`.
    private func idle(_ seen: Int, _ ms: Double?) async {
        let token = activity.newIdleToken()
        let clock = deps.clock
        let activity = activity
        let timer = ms.map { ms in
            spawn {
                await clock.sleep(ms: ms)
                if !Task.isCancelled { activity.interrupt(token) }
            }
        }
        await activity.waitIdle(token, since: seen)
        timer?.cancel()
    }

    private func loop() async {
        while !stopped {
            let seen = activity.version
            let slots = survey(epochMs())
            let ready = slots.filter {
                !$0.calls.isEmpty && !skipped($0, epochMs()) && !releasing.contains($0.source.id)
                    && !claimsInFlight.contains($0.source.id)
            }.sorted(by: byCapture)
            var read: Slot?
            for slot in ready {
                if stopped { break }
                if await attempt(slot) {
                    read = slot
                    break
                }
            }
            if stopped { break }
            if let read {
                report(read.source.id, read.decision, always: true)
                continue
            }
            report(nil, nil, always: false)
            if activity.version != seen { continue }
            await idle(seen, nextDeadline(slots))
        }
    }

    /// Starts one of the engine's tasks, counted in `activity` until it ends.
    @discardableResult
    private func spawn(_ body: @escaping @Sendable () async -> Void) -> Task<Void, Never> {
        let activity = activity
        activity.taskStarted()
        return Task {
            defer { activity.taskEnded() }
            await body()
        }
    }
}

// MARK: - Activity

/// The queue's last snapshot and the engine's wake-ups, behind a lock: the store calls back from any thread, and a
/// wake-up must not wait on the actor. `version` goes up with every snapshot, poke and stop.
///
/// It also counts the engine's tasks and how many of them wait here (the idle loop, a claim's race), with a revision
/// for every change. The app never reads those counts; the tests do, with their clock's, to tell without timing
/// anything when every task of the engine waits on something only the test can move.
final class EngineActivity: @unchecked Sendable {
    fileprivate let lock = NSLock()
    private var slips: [QueueSlip] = []
    private var _version = 0
    private var idleWaiter: (token: Int, continuation: CheckedContinuation<Void, Never>)?
    private var lastToken = 0
    private var firedToken: Int?
    private var tasks = 0
    private var parked = 0
    private var revision = 0

    var latest: [QueueSlip] { lock.withLock { slips } }
    var version: Int { lock.withLock { _version } }
    /// For the tests: the engine's tasks, how many of them wait here, and the count of changes.
    var counts: (tasks: Int, parked: Int, revision: Int) { lock.withLock { (tasks, parked, revision) } }

    func publish(_ snapshot: [QueueSlip]) {
        let waiter: CheckedContinuation<Void, Never>? = lock.withLock {
            slips = snapshot
            _version += 1
            return takeIdleWaiter()
        }
        waiter?.resume()
    }

    func wake() {
        let waiter: CheckedContinuation<Void, Never>? = lock.withLock {
            _version += 1
            return takeIdleWaiter()
        }
        waiter?.resume()
    }

    func newIdleToken() -> Int {
        lock.withLock {
            lastToken += 1
            return lastToken
        }
    }

    /// Ends the idle wait `token` without a new version: its deadline came. Before the wait starts, it marks it so the
    /// wait does not start. The mark only moves forward: a stale interrupt of an older wait, arriving late, does not
    /// overwrite a newer one's.
    func interrupt(_ token: Int) {
        let waiter: CheckedContinuation<Void, Never>? = lock.withLock {
            guard idleWaiter?.token == token else {
                firedToken = max(firedToken ?? token, token)
                return nil
            }
            return takeIdleWaiter()
        }
        waiter?.resume()
    }

    /// Waits until the version moves past `seen` or `interrupt(token)`; at once if either already happened.
    func waitIdle(_ token: Int, since seen: Int) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let now: Bool = lock.withLock {
                if _version != seen || firedToken == token { return true }
                idleWaiter = (token, continuation)
                parkLocked()
                return false
            }
            if now { continuation.resume() }
        }
    }

    func taskStarted() {
        lock.withLock {
            tasks += 1
            revision += 1
        }
    }

    func taskEnded() {
        lock.withLock {
            tasks -= 1
            revision += 1
        }
    }

    /// With the lock held.
    fileprivate func parkLocked() {
        parked += 1
        revision += 1
    }

    /// With the lock held.
    fileprivate func unparkLocked() {
        parked -= 1
        revision += 1
    }

    /// With the lock held.
    private func takeIdleWaiter() -> CheckedContinuation<Void, Never>? {
        guard let waiter = idleWaiter else { return nil }
        idleWaiter = nil
        unparkLocked()
        return waiter.continuation
    }
}

/// A value that the first of several tasks gives and one task waits for: the race between a claim and its deadline.
/// The later values are dropped, and the task that gave none (a claim that never ends) is not waited for.
private final class Latch<Value: Sendable>: @unchecked Sendable {
    private let activity: EngineActivity
    private var value: Value?
    private var waiter: CheckedContinuation<Value, Never>?

    init(_ activity: EngineActivity) {
        self.activity = activity
    }

    /// Gives the value; false if another one came first (and this one is dropped).
    @discardableResult
    func finish(_ given: Value) -> Bool {
        let (taken, waiting): (Bool, CheckedContinuation<Value, Never>?) = activity.lock.withLock {
            guard self.value == nil else { return (false, nil) }
            self.value = given
            guard let waiter = self.waiter else { return (true, nil) }
            self.waiter = nil
            activity.unparkLocked()
            return (true, waiter)
        }
        waiting?.resume(returning: given)
        return taken
    }

    func wait() async -> Value {
        await withCheckedContinuation { (continuation: CheckedContinuation<Value, Never>) in
            let ready: Value? = activity.lock.withLock {
                if let value = self.value { return value }
                self.waiter = continuation
                activity.parkLocked()
                return nil
            }
            if let ready { continuation.resume(returning: ready) }
        }
    }
}
