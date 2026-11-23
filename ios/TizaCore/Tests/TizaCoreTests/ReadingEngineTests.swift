import Foundation
import Testing
@testable import TizaCore

// The reading engine against an in-memory store, a scripted model client and a manual clock: the cases of
// web/test/engine.test.ts that iOS has (no Nano, no demo, no daily cap, no recorded reading; plan D5), each `@Test` with
// the web case's name, plus the iOS cases the plan names. A test moves the clock with `run(ms)`, which lets the engine do
// everything it can before each moment it waits for, as the web's fake clock does; see `Harness.settle()`.

private let M35 = "gemini-3.5-flash-lite"
private let M31 = "gemini-3.1-flash-lite"
private let VALUES = ["48", "7", "B", "3/4", "12"]
private let firstId = "\(testTicketId)-1"
private let secondId = "\(testTicketId)-2"

private let cloudRouting = RoutingInput(
    preference: .cloud, cloudImagesEnabled: true, localReading2: .nano, deviceCanReadLocal: false,
    localReaderActiveWithin24h: false, online: true, forceCloud: false)

private let cloudRoles = ["cloud:boxes_view \(M31)", "cloud:boxes_view_reversed \(M35)"]
private let accepted = testTypes.map { _ in "accepted null" }
private let pending = testTypes.map { _ in "pending null" }
private let exhausted = testTypes.map { _ in "needs_review retries_exhausted" }

private struct Boom: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// A value the test and the engine's task both touch.
private final class Box<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
    func update(_ change: (inout Value) -> Void) { lock.withLock { change(&stored) } }
}

/// What the engine reads from the session, which a test changes on the way.
private final class Knobs: @unchecked Sendable {
    private let lock = NSLock()
    private var _config: TizaConfig
    private var _routing: RoutingInput
    private var _forced: Bool

    init(config: TizaConfig, routing: RoutingInput, forced: Bool) {
        _config = config
        _routing = routing
        _forced = forced
    }

    var config: TizaConfig {
        get { lock.withLock { _config } }
        set { lock.withLock { _config = newValue } }
    }
    var routing: RoutingInput {
        get { lock.withLock { _routing } }
        set { lock.withLock { _routing = newValue } }
    }
    var forced: Bool {
        get { lock.withLock { _forced } }
        set { lock.withLock { _forced = newValue } }
    }
}

/// The states of a slip's boxes as the screens show them (displayStates), as "status reason".
private func boxStatuses(_ store: FakeStore, _ knobs: Knobs, _ id: String) -> [String] {
    guard let q = store.slip(id) else { return [] }
    let policy = ConsensusPolicy(arbiterAutoAccept: knobs.config.arbiterAutoAccept)
    return displayStates(q.slip, readings: q.readings, types: q.types, policy: policy).map {
        "\($0.status.rawValue) \($0.reason?.rawValue ?? "null")"
    }
}

// MARK: - Scripted client

/// A call the client got, recognized by the image it carries (seat, capture and view).
private struct Seen: Sendable {
    let role: ReaderRole
    let seat: Int
    let captureId: String
    let model: String
    let at: Double
}

private struct ReplyContext: Sendable {
    /// Every call so far, this one included.
    let calls: [Seen]
    let clock: TestClock
    let store: FakeStore
    let knobs: Knobs
}

/// Values per box (1…n, in the slip's order), an error the client throws, or a response as it is.
private enum Reply: Sendable {
    case values([String])
    case error(any Error)
    case response(ModelResponse)
}

private typealias ReplyFn = @Sendable (Seen, ReplyContext) async -> Reply

private final class ScriptedClient: ModelClient, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [Seen] = []
    private let clock: TestClock
    private let store: FakeStore
    private let knobs: Knobs
    private let reply: ReplyFn

    init(clock: TestClock, store: FakeStore, knobs: Knobs, reply: @escaping ReplyFn) {
        self.clock = clock
        self.store = store
        self.knobs = knobs
        self.reply = reply
    }

    var calls: [Seen] { lock.withLock { seen } }

    func generate(_ call: ModelCall) async throws -> ModelResponse {
        guard call.route == .cloud, let image = call.image, let tag = String(data: image, encoding: .utf8) else {
            throw Boom("expected a cloud call with an image")
        }
        let parts = tag.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, let seat = Int(parts[0]) else { throw Boom("unknown image \(tag)") }
        let role: ReaderRole =
            switch parts[2] {
            case "view": .cloudBoxesView
            case "reversed": .cloudBoxesViewReversed
            default: .cloudArbiter
            }
        let got = Seen(role: role, seat: seat, captureId: parts[1], model: call.cloudModel ?? "", at: clock.now())
        let calls = lock.withLock {
            seen.append(got)
            return seen
        }
        store.record("call \(role.rawValue) \(got.model)")
        switch await reply(got, ReplyContext(calls: calls, clock: clock, store: store, knobs: knobs)) {
        case .error(let error):
            throw error
        case .response(let response):
            return response
        case .values(let values):
            // The reversed view shows the boxes n…1: its entry k is box n + 1 − k.
            let order = role == .cloudBoxesViewReversed ? Array(values.indices.reversed()) : Array(values.indices)
            let answers = order.enumerated().map { ["box": $0.offset + 1, "text": values[$0.element]] as [String: Any] }
            let data = try JSONSerialization.data(withJSONObject: ["answers": answers], options: [.sortedKeys])
            return ModelResponse(text: String(decoding: data, as: UTF8.self), source: .inCloud)
        }
    }
}

// MARK: - Connectivity

/// The session's connection as web/src/data/connectivity.ts keeps it (and Task 10 will on iOS, plan D6), with the
/// device's network always up: a failure that looks like the network probes the origin at once; if the probe does not
/// get there, the session goes offline and probes again after probeDelay(0), probeDelay(1)… on the test clock, until a
/// probe or a call reaches the server. Each change is a notice, which the harness passes to the engine as `poke()`.
private final class FakeConnectivity: @unchecked Sendable {
    private let lock = NSLock()
    private let clock: TestClock
    private let probe: @Sendable () -> Bool
    private var unreachable = false
    private var episode = 0
    private var attempt = 0
    private var cancelProbe: (@Sendable () -> Void)?
    private var noticed = false
    private var _probes = 0

    init(clock: TestClock, probe: @escaping @Sendable () -> Bool) {
        self.clock = clock
        self.probe = probe
    }

    var online: Bool { lock.withLock { !unreachable } }
    var probes: Int { lock.withLock { _probes } }

    func confirmUnreachable() -> Bool {
        if lock.withLock({ unreachable }) { return true }
        if probeNow() { return false }
        markUnreachable()
        return true
    }

    /// A call reached the server.
    func reached() {
        lock.withLock {
            guard unreachable else { return }
            unreachable = false
            episode += 1
            cancelProbe?()
            cancelProbe = nil
            noticed = true
        }
    }

    /// Whether something changed since the last time the harness asked.
    func takeNotice() -> Bool {
        lock.withLock {
            defer { noticed = false }
            return noticed
        }
    }

    private func probeNow() -> Bool {
        lock.withLock { _probes += 1 }
        return probe()
    }

    private func markUnreachable() {
        lock.withLock {
            guard !unreachable else { return }
            unreachable = true
            episode += 1
            attempt = 0
            noticed = true
        }
        scheduleProbe()
    }

    private func scheduleProbe() {
        let (mine, delay) = lock.withLock { (episode, probeDelay(attempt: attempt)) }
        let cancel = clock.after(ms: delay) { [weak self] in self?.probeOnce(mine) }
        lock.withLock { cancelProbe = cancel }
    }

    /// A probe of the episode `mine`; the answer of an episode already over does not count.
    private func probeOnce(_ mine: Int) {
        let reachedServer = probeNow()
        let current = lock.withLock { mine == episode && unreachable }
        guard current else { return }
        if reachedServer {
            reached()
        } else {
            lock.withLock { attempt += 1 }
            scheduleProbe()
        }
    }
}

// MARK: - Harness

private struct Setup {
    var slips: [SlipDoc] = [slipDoc(1)]
    /// One per slip; nil means the slip's own images.
    var images: [SlipImagesDoc?]? = nil
    var routing = cloudRouting
    var config = TizaConfig.defaults
    /// "Read now in the cloud" for every slip.
    var forced = false
    var reply: ReplyFn = { _, _ in .values(VALUES) }
    var prepare: (FakeStore, TestClock) -> Void = { _, _ in }
    /// What the connection probe finds: by default, the server.
    var probe: @Sendable () -> Bool = { true }
    /// The engine takes its models' turns on a pacer it is given (`h.pacer`, on the test clock), as the app's, which
    /// lives longer than one engine; otherwise on its own.
    var sharedPacer = false
    /// Runs on the harness before the engine starts: for hooks of the store that change the session's knobs.
    var wire: (Harness) -> Void = { _ in }
}

private final class Harness: Sendable {
    let clock: TestClock
    let store: FakeStore
    let client: ScriptedClient
    let conn: FakeConnectivity
    let knobs: Knobs
    let engine: ReadingEngine
    let ids: [String]
    /// The pacer given to the engine, if `sharedPacer`.
    let pacer: Pacer?
    private let progressBox: Box<[EngineProgress]>

    var id: String { ids[0] }
    var progress: [EngineProgress] { progressBox.value }
    var calls: [Seen] { client.calls }
    /// The calls as "role model".
    var roles: [String] { calls.map { "\($0.role.rawValue) \($0.model)" } }

    init(_ o: Setup) {
        let clock = TestClock(T0)
        let store = FakeStore()
        ids = o.slips.enumerated().map { i, slip in
            if let images = o.images { store.add(slip, images: .some(images[i])) } else { store.add(slip) }
        }
        o.prepare(store, clock)
        let knobs = Knobs(config: o.config, routing: o.routing, forced: o.forced)
        let client = ScriptedClient(clock: clock, store: store, knobs: knobs, reply: o.reply)
        let conn = FakeConnectivity(clock: clock, probe: o.probe)
        let progressBox = Box<[EngineProgress]>([])
        let pacer = o.sharedPacer ? Pacer(clock: clock) : nil
        self.pacer = pacer
        self.clock = clock
        self.store = store
        self.knobs = knobs
        self.client = client
        self.conn = conn
        self.progressBox = progressBox
        engine = ReadingEngine(
            EngineDeps(
                store: store, client: client, clock: clock, deviceId: testDevice,
                config: { knobs.config },
                routing: {
                    var routing = knobs.routing
                    routing.online = routing.online && conn.online
                    return routing
                },
                forceCloud: { _ in knobs.forced },
                confirmUnreachable: { conn.confirmUnreachable() },
                onReached: { conn.reached() },
                onProgress: { p in progressBox.update { $0.append(p) } }, pacer: pacer))
    }

    func statuses(_ id: String? = nil) -> [String] {
        boxStatuses(store, knobs, id ?? self.id)
    }

    /// Runs the engine until it has nothing left to do before `ms` ms from now, and leaves the clock there: at each
    /// moment some sleeper or timer waits for, the engine first does everything it can.
    func run(_ ms: Double = 0) async {
        let end = clock.now() + ms
        while true {
            await settle()
            guard let next = clock.nextDue, next <= end else { break }
            clock.advance(to: next)
        }
        clock.advance(to: end)
        await settle()
    }

    /// Waits until the engine is quiescent and passes on the connection's notices, as the session does with `poke()`.
    func settle() async {
        while true {
            await quiescent()
            guard conn.takeNotice() else { return }
            await engine.poke()
        }
    }

    /// Waits, without timing anything, until every task of the engine is parked: on the clock, on a gate of the clock
    /// or on one of the engine's own waits (EngineActivity). Nothing but the test can then move it. Two equal readings
    /// of every count, with the counts' revisions in them, make one moment in which all of them held. The pool may be
    /// busy with other suites; this only polls more times.
    private func quiescent() async {
        func reading() -> [Int] {
            let engine = engine.activity.counts
            let clock = clock.counts
            return [engine.tasks, engine.parked, engine.revision, clock.parked, clock.revision]
        }
        let started = ContinuousClock.now
        while true {
            let first = reading()
            if first[0] == first[1] + first[3], reading() == first { return }
            if ContinuousClock.now - started > .seconds(600) {
                Issue.record("the engine never settled: \(first)")
                return
            }
            try? await Task.sleep(for: .milliseconds(1))
        }
    }

    /// What happened from `stop()` on, after running `ms` first.
    func stop(at ms: Double) async -> [String] {
        await run(ms)
        let mark = store.events.count
        await engine.stop()
        await run(200_000)
        return Array(store.events.dropFirst(mark))
    }

    /// Calls, claims, batches and saved logs: what the engine did with the slips.
    var work: [Int] { [calls.count, store.claims.count, store.batches.count, store.saves.count] }
}

/// Runs `body` against a started engine and stops it afterwards, as the web's afterEach.
private func withEngine(_ o: Setup = Setup(), _ body: (Harness) async throws -> Void) async throws {
    let h = Harness(o)
    o.wire(h)
    await h.engine.start()
    do {
        try await body(h)
    } catch {
        await h.engine.stop()
        throw error
    }
    await h.engine.stop()
}

private func attempts(
    _ count: Int, _ failures: Int, nextAt: Double, exhausted: Bool = false, lastFailure: String? = nil, _ models: [String]
) -> RoleAttempts {
    RoleAttempts(
        count: count, failures: failures, nextAt: nextAt, exhausted: exhausted, lastFailure: lastFailure, models: models)
}

private func batch(_ role: ReaderRole, _ model: String, at: Double, seat: Int = 1, device: String = "dev-b")
    -> ReadingBatchDoc
{
    ReadingBatchDoc(
        ticketId: testTicketId, seat: seat, captureId: "cap-\(seat)", deviceId: device,
        readings: VALUES.enumerated().map {
            BoxReading(
                reading: Reading(
                    readerId: role, kind: .boxesView, source: .inCloud, model: model, raw: $0.element, ms: 900, at: at),
                box: $0.offset + 1)
        })
}

// MARK: - startEngine

@Suite struct ReadingEngineTests {
    @Test("1. receta de nube, camino feliz: 3.1-lite y después 3.5-lite, dos lotes, todo aceptado y los intentos guardados")
    func cloudHappyPath() async throws {
        try await withEngine { h in
            await h.run()
            #expect(h.roles == cloudRoles)
            #expect(h.store.batches.map { "\($0.captureId) \($0.deviceId) \($0.readings.count)" } == ["cap-1 dev-a 5", "cap-1 dev-a 5"])
            #expect(h.statuses() == accepted)
            let saves = h.store.saves
            try #require(saves.count == 1)
            #expect(saves[0].slipId == h.id && saves[0].captureId == "cap-1" && saves[0].exhaustedBoxes == [])
            #expect(saves[0].log["cloud:boxes_view"] == attempts(1, 0, nextAt: T0 + 60_000, [M31]))
            #expect(saves[0].log["cloud:boxes_view_reversed"] == attempts(1, 0, nextAt: T0 + 60_000, [M35]))
            #expect(h.store.events.last == "release \(h.id)")
            #expect(h.progress.first == EngineProgress(slipId: h.id, done: 1, total: 1, recipe: .cloud))
        }
    }

    @Test("2. la lectura 2 falla una vez con model_error: sin lectura de ese rol, nextAt + 60 s, y se reintenta con 3.5-lite")
    func readingTwoFailsOnceAndIsRetried() async throws {
        var o = Setup()
        o.reply = { c, ctx in
            c.role == .cloudBoxesViewReversed && ctx.calls.filter({ $0.role == c.role }).count == 1
                ? .error(Boom("model overloaded")) : .values(VALUES)
        }
        try await withEngine(o) { h in
            await h.run()
            #expect(h.roles == cloudRoles)
            #expect(!h.store.batches.flatMap(\.readings).contains { $0.reading.readerId == .cloudBoxesViewReversed })
            #expect(
                h.store.saves.first?.log["cloud:boxes_view_reversed"]
                    == attempts(1, 1, nextAt: T0 + 60_000, lastFailure: "model_error", [M35]))
            #expect(h.statuses() == pending)

            await h.run(59_999)
            #expect(h.calls.count == 2)
            await h.run(1)
            #expect(Array(h.roles.dropFirst(2)) == ["cloud:boxes_view_reversed \(M35)"])
            #expect(h.calls.dropFirst(2).first?.at == T0 + 60_000)
            #expect(h.statuses() == accepted)
        }
    }

    @Test("3. 3.1-lite no responde en tres intentos de la lectura 1, que sale con 3.5-lite; el par del mismo modelo se relee con 3.1-lite")
    func sameModelPairTriggersRereadWithAnotherModel() async throws {
        let seenPending = Box<[[String]]>([])
        var o = Setup()
        o.reply = { c, ctx in
            if c.role == .cloudBoxesView && c.model == M31 { return .error(Boom("deadline exceeded")) }
            if c.role == .cloudBoxesViewReversed && c.model == M31 {
                let states = boxStatuses(ctx.store, ctx.knobs, firstId)
                seenPending.update { $0.append(states) }
            }
            return .values(VALUES)
        }
        try await withEngine(o) { h in
            await h.run(1_200_000)
            #expect(
                h.roles == [
                    "cloud:boxes_view \(M31)", "cloud:boxes_view_reversed \(M35)", "cloud:boxes_view \(M31)",
                    "cloud:boxes_view \(M31)", "cloud:boxes_view \(M35)", "cloud:boxes_view_reversed \(M31)",
                ])
            #expect(h.calls.map { $0.at - T0 } == [0, 0, 60_000, 300_000, 1_200_000, 1_200_000])
            // Before the reread: both readings with 3.5-lite agree and stay pending for being of the same model.
            #expect(seenPending.value == [testTypes.map { _ in "pending same_model" }])
            #expect(h.statuses() == accepted)
        }
    }

    @Test("4. cuatro fallas de la lectura 2 la agotan: a revisión con retries_exhausted y los 5 casilleros en exhaustedBoxes")
    func exhaustedBoxesAreSavedWithTheLog() async throws {
        var o = Setup()
        o.reply = { c, _ in c.role == .cloudBoxesViewReversed ? .error(Boom("internal")) : .values(VALUES) }
        try await withEngine(o) { h in
            await h.run(1_200_000)
            #expect(h.calls.filter { $0.role == .cloudBoxesViewReversed }.map { $0.at - T0 } == [0, 60_000, 300_000, 1_200_000])
            let last = try #require(h.store.saves.last)
            #expect(last.exhaustedBoxes == [1, 2, 3, 4, 5])
            let reversed = try #require(last.log["cloud:boxes_view_reversed"])
            #expect(reversed.count == 4 && reversed.failures == 4 && reversed.exhausted)
            #expect(h.store.doc(h.id)?.attempts.exhaustedBoxes == [1, 2, 3, 4, 5])
            #expect(h.statuses() == exhausted)
            await h.run(10_000_000)
            #expect(h.calls.count == 5)
        }
    }

    @Test("5. reclamo taken hasta t + 120 s: ninguna llamada para esa tira y un solo intento de reclamo hasta que vence")
    func takenClaimSkipsUntilLeaseEnds() async throws {
        var o = Setup()
        o.slips = [slipDoc(1, claim: SlipClaim(deviceId: "dev-b", until: T0 + 120_000))]
        try await withEngine(o) { h in
            await h.run(119_999)
            #expect(h.store.claims.map(\.result) == [.taken])
            #expect(h.calls.isEmpty)
            await h.run(1)
            #expect(h.store.claims.map { "\($0.result.rawValue) \($0.at - T0)" } == ["taken 0.0", "claimed 120000.0"])
            #expect(h.roles == cloudRoles)
        }
    }

    @Test("Sin conexión, con la receta de nube (D5): ningún reclamo, ninguna llamada ni intento anotado; con conexión otra vez, la tira se lee")
    func offlineMakesNoCloudCallAndNoAttempt() async throws {
        var o = Setup()
        o.routing.online = false
        try await withEngine(o) { h in
            let q = try #require(h.store.slip(h.id))
            let lists = TizaConfig.defaults.models
            let policy = ConsensusPolicy(arbiterAutoAccept: false)
            for preference in [ImagePreference.cloud, .auto] {
                var routing = o.routing
                routing.preference = preference
                #expect(chooseRecipe(routing) == .wait(.offline), "\(preference)")
            }
            let offlinePlan = slipStates(q, decision: .cloud, lists: lists, policy: policy, online: false, now: T0).plan
            #expect(offlinePlan == SlipPlan(calls: [], wakeAt: nil, exhaustedBoxes: []))

            await h.run(2_000_000)
            #expect(h.work == [0, 0, 0, 0])
            #expect(h.statuses() == pending)
            #expect(h.store.doc(h.id)?.attempts.log.isEmpty == true)
            #expect(h.progress.last == EngineProgress(slipId: nil, done: 0, total: 1, recipe: nil))

            // Online again (the session tells the engine with poke), the slip is read in the cloud.
            h.knobs.routing.online = true
            await h.engine.poke()
            await h.run()
            #expect(h.roles == cloudRoles)
            #expect(h.store.claims.map(\.result) == [.claimed])
            #expect(h.statuses() == accepted)
        }
    }

    @Test("7. otra captura en medio de la lectura: la segunda llamada no se hace y no queda ningún lote nuevo con la captura vieja")
    func newCaptureMidReadIsAbandoned() async throws {
        var o = Setup()
        o.prepare = { store, _ in
            store.onAppend = { batch in
                if batch.captureId == "cap-1" { store.recapture(firstId, "cap-1b") }
            }
        }
        try await withEngine(o) { h in
            await h.run(10_000)
            // The new capture is read afterwards: its first call waits the 4 s of the same model.
            #expect(
                h.calls.map { "\($0.role.rawValue) \($0.captureId) \($0.at - T0)" } == [
                    "cloud:boxes_view cap-1 0.0", "cloud:boxes_view cap-1b 4000.0",
                    "cloud:boxes_view_reversed cap-1b 4000.0",
                ])
            #expect(h.store.batches.filter { $0.captureId == "cap-1" }.count == 1)
            #expect(h.store.saves.map(\.captureId) == ["cap-1b"])
            #expect(h.statuses() == accepted)
        }
    }

    @Test("8. una llamada fallida no agrega lecturas")
    func failedCallAddsNoReadings() async throws {
        var o = Setup()
        o.reply = { c, _ in
            c.role == .cloudBoxesView ? .response(ModelResponse(text: "no es JSON", source: .inCloud)) : .values(VALUES)
        }
        try await withEngine(o) { h in
            await h.run()
            #expect(h.calls.count == 2)
            #expect(h.store.batches.count == 1)
            #expect(h.store.batches.flatMap(\.readings).map(\.reading.readerId) == testTypes.map { _ in .cloudBoxesViewReversed })
            #expect(
                h.store.saves.first?.log["cloud:boxes_view"]
                    == attempts(1, 1, nextAt: T0 + 60_000, lastFailure: "bad_json", [M31]))
        }
    }

    @Test("10. dos llamadas al mismo modelo empiezan con 4000 ms o más de diferencia")
    func pacerSpacesCallsToOneModelByFourSeconds() async throws {
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(
                h.calls.map { "\($0.seat) \($0.role.rawValue) \($0.at - T0)" } == [
                    "1 cloud:boxes_view 0.0", "1 cloud:boxes_view_reversed 0.0", "2 cloud:boxes_view 4000.0",
                    "2 cloud:boxes_view_reversed 4000.0",
                ])
            for model in [M35, M31] {
                let starts = h.calls.filter { $0.model == model }.map(\.at)
                for (a, b) in zip(starts, starts.dropFirst()) { #expect(b - a >= modelMinIntervalMs, "\(model)") }
            }
        }
    }

    /// Fix round 1, (b): R4 holds across engines. The app restarts the engine (background and back), and the new one
    /// takes its turns on the same pacer as the one before, so its first call to a model waits the 4 s since the last.
    @Test("Un motor nuevo con el pacer de la app: su primera llamada a cada modelo espera 4 s desde la del motor anterior")
    func aNewEngineOnTheAppPacerWaitsForTheEarlierEnginesCalls() async throws {
        var o = Setup()
        o.sharedPacer = true
        let h = Harness(o)
        let pacer = try #require(h.pacer)
        // The engine before called both models at T0; the new one starts 1 s later.
        await pacer.wait(for: M31)
        await pacer.wait(for: M35)
        h.clock.advance(to: T0 + 1_000)
        await h.engine.start()
        await h.run(10_000)
        #expect(h.calls.map { "\($0.role.rawValue) \($0.at - T0)" } == ["cloud:boxes_view 4000.0", "cloud:boxes_view_reversed 4000.0"])
        await h.engine.stop()
    }

    @Test("13. el interruptor de Remote Config se apaga entre la primera y la segunda llamada de nube: la segunda no se hace y no se registra su intento")
    func switchOffMidSlipStopsCloud() async throws {
        try await secondCallIsDropped { $0.config.cloudImagesEnabled = false }
    }

    @Test("13. el docente pasa a \"Solo mis dispositivos\" entre la primera y la segunda llamada de nube: la segunda no se hace y no se registra su intento")
    func switchToDevicesOnlyMidSlipStopsCloud() async throws {
        try await secondCallIsDropped { $0.routing.preference = .devicesOnly }
    }

    private func secondCallIsDropped(_ flip: @escaping @Sendable (Knobs) -> Void) async throws {
        var o = Setup()
        o.reply = { c, ctx in
            if c.role == .cloudBoxesView { flip(ctx.knobs) }
            return .values(VALUES)
        }
        try await withEngine(o) { h in
            await h.run(2_000_000)
            #expect(h.roles == ["cloud:boxes_view \(M31)"])
            #expect(h.store.saves.first.map { Array($0.log.keys) } == ["cloud:boxes_view"])
            #expect(h.store.batches.count == 1)
        }
    }

    @Test("El docente pasa a \"Solo mis dispositivos\" mientras una llamada espera el turno de su modelo: la llamada no sale y no se registra su intento")
    func switchDuringThePacerWaitDropsTheCall() async throws {
        // Slip 2's first call waits 4 s for its model's turn; the teacher switches at 2 s.
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        try await withEngine(o) { h in
            await h.run(2_000)
            h.knobs.routing.preference = .devicesOnly
            await h.run(10_000)
            #expect(h.calls.map(\.seat) == [1, 1])
            #expect(h.store.saves.map(\.slipId) == [firstId, secondId])
            #expect(h.store.saves.last?.log.isEmpty == true)
            #expect(h.store.events.last == "release \(secondId)")
        }
    }

    // MARK: A network failure is not a model failure (I1)

    private func reversedAt(_ h: Harness) -> [Double] {
        h.calls.filter { $0.role == .cloudBoxesViewReversed }.map { $0.at - T0 }
    }

    @Test("Failed to fetch con navigator.onLine en true: ningún intento, nada agotado, sin conexión hasta que la sonda llega al servidor; entonces la tira se lee")
    func confirmedCutIsNotAnAttemptAndStopsCloud() async throws {
        try await cutUntilRecovered(at: 45_000) { _, net in net.value = false }
    }

    @Test("Failed to fetch con navigator.onLine en true: ningún intento, nada agotado, sin conexión hasta que otra llamada de la sesión llega a la nube; entonces la tira se lee")
    func cutEndsWhenAnotherCallReachesTheCloud() async throws {
        try await cutUntilRecovered(at: 20_000) { h, _ in h.conn.reached() }
    }

    /// The device's network stays up, but a call cannot get out (iOS: a URLError of plan D6).
    private func cutUntilRecovered(at: Double, _ recover: (Harness, Box<Bool>) -> Void) async throws {
        let net = Box(true)  // cut
        var o = Setup()
        o.reply = { _, _ in net.value ? .error(URLError(.notConnectedToInternet)) : .values(VALUES) }
        o.probe = { !net.value }
        try await withEngine(o) { h in
            await h.run(10_000)
            // A single call: after it the engine plans no more cloud calls, nor claims.
            #expect(h.roles == ["cloud:boxes_view \(M31)"])
            #expect(h.store.claims.count == 1)
            let last = try #require(h.store.saves.last)
            #expect(last.log.isEmpty && last.exhaustedBoxes.isEmpty)
            #expect(h.statuses() == pending)
            #expect(!h.conn.online)

            // The probe at 15 s does not get there yet.
            await h.run(10_000)
            #expect(h.calls.count == 1)
            #expect(!h.conn.online)

            recover(h, net)
            net.value = false
            await h.run(at - 20_000)
            #expect(h.conn.online)
            #expect(Array(h.roles.dropFirst()) == cloudRoles)
            #expect(h.calls.dropFirst().first.map { $0.at - T0 } == at)
            #expect(h.statuses() == accepted)
            #expect(h.store.saves.last?.log["cloud:boxes_view"].map { "\($0.count) \($0.failures)" } == "1 0")
        }
    }

    @Test("la misma falla con la sonda llegando al servidor (un endpoint bloqueado, CORS): un intento model_error, la sesión sigue con conexión y las fallas seguidas la agotan")
    func reachableProbeCountsTheFailure() async throws {
        var o = Setup()
        o.reply = { c, _ in c.role == .cloudBoxesViewReversed ? .error(URLError(.cannotConnectToHost)) : .values(VALUES) }
        try await withEngine(o) { h in
            await h.run()
            #expect(
                h.store.saves.last?.log["cloud:boxes_view_reversed"]
                    == attempts(1, 1, nextAt: T0 + 60_000, lastFailure: "model_error", [M35]))
            #expect(h.conn.online)
            #expect(h.conn.probes == 1)

            await h.run(1_200_000)
            #expect(reversedAt(h) == [0, 60_000, 300_000, 1_200_000])
            let reversed = try #require(h.store.saves.last?.log["cloud:boxes_view_reversed"])
            #expect(reversed.count == 4 && reversed.failures == 4 && reversed.exhausted)
            #expect(h.statuses() == exhausted)
            #expect(h.conn.online)
            #expect(h.conn.probes == 4)
        }
    }

    @Test("una falla de red en la lectura 2 no anota nada de ella: la lectura 1 queda como estaba")
    func networkFailureOnReadingTwoNotesNothingOfIt() async throws {
        let net = Box(false)
        var o = Setup()
        o.reply = { c, _ in
            if c.role == .cloudBoxesView { net.value = true }
            return net.value && c.role == .cloudBoxesViewReversed ? .error(URLError(.timedOut)) : .values(VALUES)
        }
        o.probe = { !net.value }
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(h.store.saves.last.map { Array($0.log.keys) } == ["cloud:boxes_view"])
            net.value = false
            await h.run(10_000)
            #expect(Array(h.roles.dropFirst(2)) == ["cloud:boxes_view_reversed \(M35)"])
            #expect(h.statuses() == accepted)
        }
    }

    // MARK: Skips

    @Test("imágenes que no cargan: ninguna llamada y un solo reclamo hasta que la tira cambia")
    func missingImagesSkipUntilTheSlipChanges() async throws {
        var o = Setup()
        o.images = [nil]
        try await withEngine(o) { h in
            await h.run(1_000_000)
            #expect(h.store.claims.count == 1)
            #expect(h.calls.isEmpty)
            h.store.recapture(h.id, "cap-1b")
            await h.run()
            #expect(h.calls.map(\.captureId) == ["cap-1b", "cap-1b"])
        }
    }

    @Test("imágenes que no cargan: un poke vuelve a intentar")
    func pokeRetriesMissingImages() async throws {
        var o = Setup()
        o.images = [nil]
        try await withEngine(o) { h in
            await h.run()
            #expect(h.calls.isEmpty)
            h.store.setImages(h.id, imagesOf(try #require(h.store.doc(h.id))))
            await h.engine.poke()
            await h.run()
            #expect(h.calls.count == 2)
        }
    }

    @Test("reclamo stale: se saltea la tira hasta que cambia, y la misma vuelta sigue con la siguiente")
    func staleClaimSkipsUntilTheSlipChanges() async throws {
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.prepare = { store, _ in store.forcedClaim = { $0 == firstId ? .stale : nil } }
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(h.store.claims.map { "\($0.slipId) \($0.result.rawValue)" } == ["\(firstId) stale", "\(secondId) claimed"])
            #expect(h.calls.allSatisfy { $0.seat == 2 })
            h.store.forcedClaim = nil
            h.store.recapture(firstId, "cap-1b")
            await h.run(10_000)
            #expect(h.calls.filter { $0.seat == 1 }.map(\.captureId) == ["cap-1b", "cap-1b"])
        }
    }

    // MARK: The claim

    @Test("renueva el reclamo cada 30 s mientras dura la tira y lo suelta al final")
    func renewsEveryThirtySecondsAndReleasesAtTheEnd() async throws {
        // The first call takes 70 s: the engine renews at 30 s and at 60 s.
        var o = Setup()
        o.reply = { c, ctx in
            if c.role == .cloudBoxesView { await ctx.clock.sleep(ms: 70_000) }
            return .values(VALUES)
        }
        try await withEngine(o) { h in
            await h.run(70_000)
            let lease = h.store.events.filter { ["claim", "renew", "save", "release"].contains($0.split(separator: " ").first ?? "") }
            #expect(lease == ["claim \(h.id)", "renew \(h.id)", "renew \(h.id)", "save \(h.id)", "release \(h.id)"])
            await h.run(200_000)
            #expect(h.store.events.filter { $0.hasPrefix("renew") }.count == 2)
            #expect(renewMs == 30_000 && leaseMs == 120_000)
        }
    }

    @Test("stop: no hace más llamadas")
    func stopMakesNoMoreCalls() async throws {
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        try await withEngine(o) { h in
            await h.engine.stop()
            await h.run(10_000)
            #expect(h.calls.isEmpty)
        }
    }

    @Test("dos lectores de una captura no se pisan los intentos (D3): saveAttempts recibe solo las claves que anotó esta lectura, y la que otro equipo anotó mientras queda")
    func twoReadersOfACaptureKeepEachOthersKeys() async throws {
        // Another device noted a Nano key of this capture before the reading started, and another while it reads.
        let before = attempts(1, 0, nextAt: T0 + 60_000, ["gemini-nano"])
        let meanwhile = attempts(1, 1, nextAt: T0 + 60_000, lastFailure: "bad_json", ["gemini-nano"])
        var o = Setup()
        o.slips = [slipDoc(1, attempts: SlipAttempts(captureId: "cap-1", log: ["nano:boxes_view": before], exhaustedBoxes: []))]
        o.reply = { _, ctx in
            if ctx.calls.count == 1 { ctx.store.update(firstId) { $0.attempts.log["nano:per_box#1"] = meanwhile } }
            return .values(VALUES)
        }
        try await withEngine(o) { h in
            await h.run()
            let saved = try #require(h.store.saves.first)
            #expect(saved.touched == ["cloud:boxes_view", "cloud:boxes_view_reversed"])
            // The log goes whole, with the other device's key it saw at the start: what changes is which keys are written.
            #expect(saved.log["nano:boxes_view"] == before)
            #expect(saved.log["nano:per_box#1"] == nil)
            let log = try #require(h.store.doc(h.id)).attempts.log
            #expect(log["nano:per_box#1"] == meanwhile, "the key another reader saved meanwhile stays")
            #expect(log["nano:boxes_view"] == before)
            #expect(log["cloud:boxes_view"] == attempts(1, 0, nextAt: T0 + 60_000, [M31]))
            #expect(log["cloud:boxes_view_reversed"] == attempts(1, 0, nextAt: T0 + 60_000, [M35]))
        }
    }

    @Test("iOS: un motor detenido mientras espera su reclamo no sondea la conexión cuando el reclamo vence (revisión final, menor 5)")
    func aStoppedEngineDoesNotProbe() async throws {
        let hold = Box<Gate?>(nil)
        var o = Setup()
        o.probe = { false }
        o.prepare = { store, clock in
            let gate = clock.gate()
            hold.value = gate
            store.claimHold = gate
        }
        try await withEngine(o) { h in
            await h.run(1_000)
            await h.engine.stop()
            // The claim's deadline passes after stop(): it answers `offline`, and the engine must not probe.
            await h.run(claimTimeoutMs + 1_000)
            #expect(h.conn.probes == 0)
            #expect(h.conn.online)
            #expect(h.calls.isEmpty)
            h.store.claimHold = nil
            hold.value?.open()
            await h.run(1_000)
        }
    }

    /// Ledger 159 (2): the idle wait's token only moves forward. A deadline that fires before its wait starts marks
    /// it, and a stale interrupt of an older wait that arrives later does not overwrite that mark, so the wait still
    /// ends at once instead of parking until the next snapshot or poke.
    @Test("iOS: una interrupción vieja no pisa la marca de una espera más nueva")
    func aStaleInterruptDoesNotHideANewerOne() async {
        let activity = EngineActivity()
        let older = activity.newIdleToken()
        let newer = activity.newIdleToken()
        activity.interrupt(newer)
        activity.interrupt(older)
        let finished = Box(false)
        let seen = activity.version
        let waiter = Task {
            await activity.waitIdle(newer, since: seen)
            finished.value = true
        }
        while !finished.value && activity.counts.parked == 0 { await Task.yield() }
        let parked = activity.counts.parked > 0
        activity.wake()  // frees a wait that parked
        await waiter.value
        #expect(!parked, "the wait parked although its deadline had fired")
    }

    @Test("stop durante una llamada de nube en curso: ni lote ni saveAttempts después, y el reclamo se suelta")
    func stopDuringACloudCall() async throws {
        // The first call takes 10 s; the engine stops at 5 s.
        var o = Setup()
        o.reply = { c, ctx in
            if c.role == .cloudBoxesView && ctx.calls.count == 1 { await ctx.clock.sleep(ms: 10_000) }
            return .values(VALUES)
        }
        try await withEngine(o) { h in
            let after = await h.stop(at: 5_000)
            #expect(h.calls.count == 1)
            #expect(after.filter { $0.hasPrefix("append") || $0.hasPrefix("save") || $0.hasPrefix("call") }.isEmpty)
            #expect(after.contains("release \(h.id)"))
            #expect(h.store.batches.isEmpty)
            #expect(h.store.saves.isEmpty)
        }
    }

    @Test("stop durante la espera del pacer: ni llamada ni saveAttempts, y el reclamo se suelta")
    func stopDuringThePacerWait() async throws {
        // Slip 2 waits 4 s for its first call (the same model as slip 1's); the engine stops at 2 s.
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        try await withEngine(o) { h in
            let after = await h.stop(at: 2_000)
            #expect(h.calls.allSatisfy { $0.seat == 1 })
            #expect(after.filter { $0.hasPrefix("append") || $0.hasPrefix("save") || $0.hasPrefix("call") }.isEmpty)
            #expect(after.contains("release \(secondId)"))
            #expect(h.store.saves.map(\.slipId) == [firstId])
        }
    }

    @Test("las lecturas que resuelven la tira llegan entre el plan y el reclamo: ninguna llamada para esa tira")
    func readingsThatSettleTheSlipArriveDuringTheClaim() async throws {
        var o = Setup()
        o.prepare = { store, _ in
            // The queue was still loading: this slip's batches arrive while the claim goes to the server.
            store.onClaim = { _ in
                store.onClaim = nil
                store.appendFromElsewhere(batch(.cloudBoxesView, M31, at: T0 - 5_000))
                store.appendFromElsewhere(batch(.cloudBoxesViewReversed, M35, at: T0 - 5_000))
            }
        }
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(h.calls.isEmpty)
            #expect(h.store.claims.count == 1)
            #expect(h.store.saves.isEmpty)
            #expect(h.store.events.last == "release \(h.id)")
            #expect(h.statuses() == accepted)
        }
    }

    // MARK: A settled slip does not go back to a model (task 18, F3)

    @Test("una tira cuyo único casillero a revisión es crop_flagged no vuelve a un modelo, ni forzada ni con otra receta")
    func cropFlaggedSlipNeverGoesBackToAModel() async throws {
        var o = Setup()
        o.slips = [slipDoc(1, cropFlags: [false, true, false, false, false])]
        try await withEngine(o) { h in
            await h.run()
            #expect(h.roles == cloudRoles)
            #expect(h.statuses() == accepted.enumerated().map { $0.offset == 1 ? "needs_review crop_flagged" : $0.element })
            let before = h.work

            h.knobs.forced = true
            await h.engine.poke()
            await h.run(2_000_000)
            // iOS has no local recipe (D5): "another recipe" is Automatic, which reads in the cloud by rule 5.
            h.knobs.forced = false
            h.knobs.routing.preference = .auto
            await h.engine.poke()
            await h.run(2_000_000)
            #expect(h.work == before)
        }
    }

    // MARK: Lagging queue

    @Test("La cola tarda en mostrar lo que escribió este equipo: el motor nunca repite una llamada que ya hizo")
    func laggingQueueNeverRepeatsACall() async throws {
        var o = Setup()
        o.reply = { c, ctx in
            c.role == .cloudBoxesViewReversed && ctx.calls.filter({ $0.role == c.role }).count == 1
                ? .error(Boom("model overloaded")) : .values(VALUES)
        }
        o.prepare = { store, _ in store.lagging = true }
        try await withEngine(o) { h in
            await h.run(10_000)
            // The queue shows neither the batch of reading 1 nor the log, yet reading 1 is not asked for again, and
            // reading 2 waits for its retry.
            let shown = try #require(h.store.slip(h.id))
            #expect(shown.readings.isEmpty && shown.slip.attempts.log.isEmpty)
            #expect(h.roles == cloudRoles)

            await h.run(60_000)
            #expect(h.roles == cloudRoles + ["cloud:boxes_view_reversed \(M35)"])
            #expect(h.calls.last?.at == T0 + 60_000)
            #expect(h.store.saves.last?.log["cloud:boxes_view_reversed"]?.count == 2)

            // When the queue catches up, what it shows and what the engine remembers are the same readings, once.
            h.store.catchUp()
            await h.run(2_000_000)
            #expect(h.calls.count == 3)
            #expect(h.store.slip(h.id)?.readings.count == 10)
            #expect(h.statuses() == accepted)
        }
    }
}

// MARK: - "Read now in the cloud" re-arms the exhausted cloud readings, once per request (M3)

@Suite struct CloudRearmEngineTests {
    /// What the read page does on the request: the mark of the exhausted cloud keys of the current capture.
    private func press(_ h: Harness) {
        h.store.update(h.id) { $0.cloudRearm = cloudRearmFor($0) }
    }

    private func reversedAt(_ h: Harness) -> [Double] {
        h.calls.filter { $0.role == .cloudBoxesViewReversed }.map { $0.at - T0 }
    }

    @Test("una tira con la lectura 2 agotada recibe una ronda nueva por cada pedido, y solo una; las fallas anteriores siguen contadas")
    func rearmReopensExhaustedCloudKeysOnce() async throws {
        let fixed = Box(false)
        var o = Setup()
        o.reply = { c, _ in c.role == .cloudBoxesViewReversed && !fixed.value ? .error(Boom("internal")) : .values(VALUES) }
        try await withEngine(o) { h in
            await h.run(1_200_000)
            #expect(reversedAt(h) == [0, 60_000, 300_000, 1_200_000])
            #expect(h.statuses() == exhausted)
            // Without a request, nothing reopens it.
            await h.run(1_000_000)
            #expect(reversedAt(h).count == 4)

            press(h)
            await h.run(1_200_000)
            #expect(Array(reversedAt(h).dropFirst(4)) == [2_200_000, 2_260_000, 2_500_000, 3_400_000])
            let reversed = try #require(h.store.saves.last?.log["cloud:boxes_view_reversed"])
            #expect(reversed.count == 4 && reversed.failures == 8 && reversed.exhausted)
            #expect(h.statuses() == exhausted)
            await h.run(10_000_000)
            #expect(reversedAt(h).count == 8)

            fixed.value = true
            press(h)
            await h.run(10_000)
            #expect(reversedAt(h).count == 9)
            #expect(h.statuses() == accepted)
        }
    }

    /// The slip of capture `cap-1` with reading 1 done and reading 2 exhausted (four failures, the last at T0 − 1 s).
    private func exhaustedSlip(_ rearm: CloudRearm?) -> Setup {
        let log: AttemptLog = [
            "cloud:boxes_view": attempts(1, 0, nextAt: T0 - 50_000, [M31]),
            "cloud:boxes_view_reversed": attempts(
                4, 4, nextAt: T0 - 1_000, exhausted: true, lastFailure: "model_error", [M35, M31, M35, M31]),
        ]
        var o = Setup()
        o.slips = [
            slipDoc(
                1, attempts: SlipAttempts(captureId: "cap-1", log: log, exhaustedBoxes: [1, 2, 3, 4, 5]), cloudRearm: rearm)
        ]
        o.prepare = { store, _ in store.preload([batch(.cloudBoxesView, M31, at: T0 - 100_000)]) }
        return o
    }

    @Test("la marca queda guardada en la tira: otra carga de la página (un motor nuevo) la aplica")
    func savedMarkIsAppliedByANewEngine() async throws {
        let mark = CloudRearm(captureId: "cap-1", keys: ["cloud:boxes_view_reversed": RearmKey(count: 4, nextAt: T0 - 1_000)])
        try await withEngine(exhaustedSlip(mark)) { h in
            #expect(h.statuses() == exhausted)
            await h.run()
            #expect(h.roles == ["cloud:boxes_view_reversed \(M35)"])
            #expect(h.statuses() == accepted)
        }
    }

    @Test("una marca ya usada (la clave se agotó otra vez después) no rearma nada")
    func usedMarkRearmsNothing() async throws {
        try await rearmsNothing(
            CloudRearm(captureId: "cap-1", keys: ["cloud:boxes_view_reversed": RearmKey(count: 4, nextAt: T0 - 9_000)]))
    }

    @Test("la marca de otra captura no rearma nada")
    func otherCapturesMarkRearmsNothing() async throws {
        try await rearmsNothing(
            CloudRearm(captureId: "cap-0", keys: ["cloud:boxes_view_reversed": RearmKey(count: 4, nextAt: T0 - 1_000)]))
    }

    @Test("ninguna marca no rearma nada")
    func noMarkRearmsNothing() async throws {
        try await rearmsNothing(nil)
    }

    private func rearmsNothing(_ rearm: CloudRearm?) async throws {
        try await withEngine(exhaustedSlip(rearm)) { h in
            await h.run(2_000_000)
            #expect(h.calls.isEmpty)
            #expect(h.statuses() == exhausted)
        }
    }

    @Test("cloudRearmFor: las claves de nube agotadas de la captura vigente, con su cuenta y su hora; sin ninguna, null")
    func cloudRearmForTakesTheExhaustedCloudKeys() throws {
        let slip = try #require(exhaustedSlip(nil).slips.first)
        #expect(
            cloudRearmFor(slip)
                == CloudRearm(captureId: "cap-1", keys: ["cloud:boxes_view_reversed": RearmKey(count: 4, nextAt: T0 - 1_000)]))
        #expect(cloudRearmFor(slipDoc(1)) == nil)
        // A log of another capture does not count.
        var other = slip
        other.captureId = "cap-2"
        #expect(cloudRearmFor(other) == nil)
        // The exhausted local keys are not the cloud's.
        let local: AttemptLog = [
            "nano:per_box#1": attempts(1, 1, nextAt: T0, exhausted: true, lastFailure: "route_violation", [onDeviceModel])
        ]
        #expect(cloudRearmFor(slipDoc(1, attempts: SlipAttempts(captureId: "cap-1", log: local, exhaustedBoxes: []))) == nil)
    }
}

// MARK: - The claim has a deadline (M5), and is released in the background (task 18, F4)

@Suite struct ClaimEngineTests {
    private func leaseEvents(_ h: Harness) -> [String] {
        h.store.events.filter { $0.hasPrefix("claim") || $0.hasPrefix("renew") || $0.hasPrefix("release") }
    }

    // Fix round 3 (iOS, not the web's cases "una transacción de reclamo que nunca termina: a los 20 s el motor lee sin
    // reclamo" and "un reclamo que se toma tarde queda a su plazo"): every call the iPhone plans is a cloud call, so the
    // engine never reads a capture it has not claimed while online, and a claim that comes after its deadline is
    // released. The web keeps both for its local recipe, which reads without a network.

    @Test("iOS: una transacción de reclamo que no termina no deja leer la tira sin reclamo; cuando termina, el reclamo tardío se suelta y la tira se reclama otra vez y se lee")
    func aHungClaimNeverLetsTheSlipBeReadUnclaimed() async throws {
        let hold = Box<Gate?>(nil)
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.prepare = { store, clock in
            let gate = clock.gate()
            hold.value = gate
            store.claimHold = gate
        }
        try await withEngine(o) { h in
            await h.run(60_000)
            #expect(h.calls.isEmpty)
            // Each slip's claim once: while its transaction runs the slip is not claimed again.
            #expect(leaseEvents(h) == ["claim \(firstId)", "claim \(secondId)"])
            // The transactions end at 60 s, after their deadlines: both claims are released, then taken again and read.
            h.store.claimHold = nil
            hold.value?.open()
            await h.run(30_000)
            #expect(h.calls.count == 4)
            #expect(h.calls.allSatisfy { $0.at - T0 >= 60_000 })
            let events = leaseEvents(h)
            for id in [firstId, secondId] {
                let claims = events.indices.filter { events[$0] == "claim \(id)" }
                let release = events.firstIndex(of: "release \(id)")
                #expect(claims.count == 2, "\(id): \(events)")
                if claims.count == 2, let release { #expect(claims[0] < release && release < claims[1], "\(events)") }
            }
            #expect(h.statuses(firstId) == accepted)
            #expect(h.statuses(secondId) == accepted)
            #expect(claimTimeoutMs == 20_000)
        }
    }

    @Test("iOS: un reclamo que se toma después del plazo se suelta; la tira se vuelve a reclamar y se lee con reclamo")
    func aLateClaimIsReleased() async throws {
        let hold = Box<Gate?>(nil)
        var o = Setup()
        o.prepare = { store, clock in
            let gate = clock.gate()
            hold.value = gate
            store.claimHold = gate
        }
        try await withEngine(o) { h in
            // The deadline passes at 20 s: no call. The transaction ends at 25 s.
            await h.run(25_000)
            #expect(h.calls.isEmpty)
            h.store.claimHold = nil
            hold.value?.open()
            await h.run(10_000)
            #expect(h.calls.map { $0.at - T0 } == [25_000, 25_000])
            #expect(h.store.claims.map { "\($0.result.rawValue) \($0.at - T0)" } == ["claimed 0.0", "claimed 25000.0"])
            #expect(leaseEvents(h) == ["claim \(h.id)", "release \(h.id)", "claim \(h.id)", "release \(h.id)"])
            #expect(h.store.doc(h.id)?.claim == nil)
        }
    }

    @Test("iOS: un reclamo que da offline con la sesión en línea no deja leer la tira; si la sonda llega (una falla más), se saltea y se reclama otra vez a los 5 s")
    func anOfflineClaimWhileOnlineSkipsTheSlipAndRetries() async throws {
        let offline = Box(2)
        var o = Setup()
        o.prepare = { store, _ in
            store.forcedClaim = { _ in
                var answer: ClaimResult?
                offline.update { left in
                    if left > 0 {
                        left -= 1
                        answer = .offline
                    }
                }
                return answer
            }
        }
        try await withEngine(o) { h in
            await h.run(unclaimedRetryMs - 1)
            #expect(h.calls.isEmpty)
            await h.run(unclaimedRetryMs + 1)
            #expect(h.store.claims.map(\.result) == [.offline, .offline, .claimed])
            #expect(h.calls.map { $0.at - T0 } == [2 * unclaimedRetryMs, 2 * unclaimedRetryMs])
            #expect(h.statuses() == accepted)
            #expect(unclaimedRetryMs == 5_000)
            // Each `offline` probed the connection (fix round 4), which got there: the session stayed online.
            #expect(h.conn.probes == 2)
            #expect(h.conn.online)
        }
    }

    // Fix round 4: a claim that answers `offline` while online is what plan D6 calls a failure that looks like the
    // network (Firestore `unavailable`, or no answer within the claim's deadline, a timeout), so the session probes the
    // origin, as after a cloud call that fails that way. Without it, a network path without internet (a captive portal,
    // a Wi-Fi without an uplink) never went "No connection": no call was made, so nothing probed, and the engine
    // claimed slip after slip without end.

    @Test("iOS: un reclamo que da offline sondea la conexión; si la sonda no llega, la sesión queda sin conexión: ningún reclamo más, ninguna llamada ni intento anotado; cuando la sonda llega, las tiras se reclaman y se leen")
    func anOfflineClaimThatTheProbeConfirmsTakesTheSessionOffline() async throws {
        let cut = Box(true)
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.probe = { !cut.value }
        o.prepare = { store, _ in store.forcedClaim = { _ in cut.value ? .offline : nil } }
        try await withEngine(o) { h in
            await h.run(300_000)
            // One claim, the first slip's: the second, planned in the same round, is not claimed once the session is
            // offline, and neither is claimed again while it is.
            #expect(leaseEvents(h) == ["claim \(firstId)"])
            #expect(h.store.claims.map(\.result) == [.offline])
            #expect(h.work == [0, 1, 0, 0])
            #expect(!h.conn.online)
            // What goes out meanwhile is the session's probes: at 0 s, then at 15, 45, 105, 165, 225 and 285 s.
            #expect(h.conn.probes == 7)
            #expect(h.statuses(firstId) == pending)
            #expect(h.statuses(secondId) == pending)
            #expect(h.progress.last == EngineProgress(slipId: nil, done: 0, total: 2, recipe: nil))

            // The cut ends: the probe at 345 s gets there, and both slips are claimed and read.
            cut.value = false
            await h.run(60_000)
            #expect(h.conn.online)
            #expect(
                h.store.claims.map { "\($0.result.rawValue) \($0.at - T0)" } == [
                    "offline 0.0", "claimed 345000.0", "claimed 345000.0",
                ])
            #expect(h.calls.count == 4)
            #expect(h.calls.allSatisfy { $0.at - T0 >= 345_000 })
            #expect(h.statuses(firstId) == accepted)
            #expect(h.statuses(secondId) == accepted)
        }
    }

    @Test("iOS: un reclamo que no termina en su plazo, con una red que no llega: a los 20 s la sonda deja la sesión sin conexión y no se reclama nada más; el reclamo tardío se suelta, y al volver la conexión las tiras se leen")
    func aClaimDeadlineThatTheProbeConfirmsTakesTheSessionOffline() async throws {
        let cut = Box(true)
        let hold = Box<Gate?>(nil)
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.probe = { !cut.value }
        o.prepare = { store, clock in
            let gate = clock.gate()
            hold.value = gate
            store.claimHold = gate
        }
        try await withEngine(o) { h in
            await h.run(claimTimeoutMs - 1)
            #expect(h.conn.online)
            #expect(h.conn.probes == 0)
            // The deadline: the engine probes at once, and the probe does not get there.
            await h.run(1)
            #expect(!h.conn.online)
            #expect(h.conn.probes == 1)
            await h.run(100_000)
            #expect(leaseEvents(h) == ["claim \(firstId)"])
            #expect(h.calls.isEmpty)

            // The transaction ends at 120 s, with the claim taken: it is released, and nothing else is claimed.
            h.store.claimHold = nil
            hold.value?.open()
            await h.run(10_000)
            #expect(leaseEvents(h) == ["claim \(firstId)", "release \(firstId)"])
            #expect(h.store.doc(firstId)?.claim == nil)
            #expect(h.calls.isEmpty)
            #expect(h.store.saves.isEmpty)
            #expect(!h.conn.online)

            // The cut ends at 130 s: the probe at 185 s gets there, and both slips are claimed and read.
            cut.value = false
            await h.run(60_000)
            #expect(h.conn.online)
            #expect(h.calls.count == 4)
            #expect(h.calls.allSatisfy { $0.at - T0 >= 185_000 })
            #expect(h.statuses(firstId) == accepted)
            #expect(h.statuses(secondId) == accepted)
        }
    }

    @Test("iOS: la sesión pierde la conexión entre el plan y el reclamo: la tira no se lee sin reclamo, aunque la conexión vuelva antes de su llamada; con conexión otra vez, se reclama y después se lee")
    func aSlipIsNotReadUnclaimedWhenTheSessionDropsAfterThePlan() async throws {
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.wire = { h in
            let knobs = h.knobs
            // The first slip's claim: another device has it, and the connection drops meanwhile. The second slip was
            // planned online in the same round.
            h.store.forcedClaim = { id in id == firstId ? .taken : nil }
            h.store.onClaim = { id in if id == firstId { knobs.routing.online = false } }
            // A flapping path: loading a slip's images brings the connection back, before the call's turn.
            h.store.onLoadImages = { _ in knobs.routing.online = true }
        }
        try await withEngine(o) { h in
            await h.run()
            #expect(h.calls.isEmpty)
            #expect(leaseEvents(h) == ["claim \(firstId)"])
            #expect(h.store.saves.isEmpty)

            // Online again (the session pokes the engine): the second slip is claimed, and only then read.
            h.knobs.routing.online = true
            await h.engine.poke()
            await h.run()
            #expect(
                h.store.claims.map { "\($0.slipId) \($0.result.rawValue)" } == [
                    "\(firstId) taken", "\(secondId) claimed",
                ])
            #expect(h.calls.map(\.seat) == [2, 2])
            let events = h.store.events
            let claim = try #require(events.firstIndex(of: "claim \(secondId)"))
            let call = try #require(events.firstIndex { $0.hasPrefix("call") })
            #expect(claim < call, "\(events)")
            #expect(h.statuses(secondId) == accepted)
        }
    }

    @Test("la tira siguiente empieza aunque el reclamo de la anterior todavía se esté soltando")
    func nextSlipStartsWhileThePreviousClaimIsReleased() async throws {
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.prepare = { store, clock in store.releaseHold = clock.gate() }
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(
                h.calls.map { "\($0.seat) \($0.role.rawValue)" } == [
                    "1 cloud:boxes_view", "1 cloud:boxes_view_reversed", "2 cloud:boxes_view", "2 cloud:boxes_view_reversed",
                ])
            #expect(h.store.events.filter { $0.hasPrefix("release") } == ["release \(firstId)", "release \(secondId)"])
        }
    }

    @Test("Mientras su reclamo se suelta, la misma tira no se vuelve a reclamar; al soltarse, sigue con su reintento (la web lo prueba con una falla local)")
    func releasingSlipIsNotClaimedAgainUntilReleased() async throws {
        let hold = Box<Gate?>(nil)
        var o = Setup()
        o.reply = { c, ctx in
            c.role == .cloudBoxesViewReversed && ctx.calls.filter({ $0.role == c.role }).count == 1
                ? .error(Boom("model overloaded")) : .values(VALUES)
        }
        o.prepare = { store, clock in
            let gate = clock.gate()
            hold.value = gate
            store.releaseHold = gate
        }
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(h.calls.count == 2)
            // Reading 2's retry comes due at 60 s, while the claim is still being released.
            await h.run(60_000)
            #expect(h.calls.count == 2)
            #expect(h.store.claims.count == 1)

            h.store.releaseHold = nil
            hold.value?.open()
            await h.run()
            #expect(h.store.claims.map(\.result) == [.claimed, .claimed])
            #expect(Array(h.roles.dropFirst(2)) == ["cloud:boxes_view_reversed \(M35)"])
            #expect(h.calls.last?.at == T0 + 70_000)
            #expect(h.statuses() == accepted)
        }
    }

    @Test("una falla al soltar el reclamo va a la consola y el motor sigue con la tira siguiente")
    func releaseFailureDoesNotStopTheEngine() async throws {
        var o = Setup()
        o.slips = [slipDoc(1), slipDoc(2)]
        o.prepare = { store, _ in store.releaseError = StoreFailure(description: "permission-denied") }
        try await withEngine(o) { h in
            await h.run(10_000)
            #expect(h.calls.filter { $0.seat == 2 }.count == 2)
            #expect(h.statuses(secondId) == accepted)
        }
    }
}

// MARK: - queueSlip

@Suite struct QueueSlipTests {
    @Test("lleva solo las lecturas de la captura vigente, con su casillero, y los tipos en el orden de las preguntas")
    func queueSlipTakesTheCurrentCaptureReadings() {
        let slip = slipDoc(1)
        func reading(_ box: Int, _ raw: String) -> BoxReading {
            BoxReading(
                reading: Reading(readerId: .nanoPerBox, kind: .perBox, source: .onDevice, model: onDeviceModel, raw: raw, at: 1),
                box: box)
        }
        let batches = [
            ReadingBatchDoc(ticketId: testTicketId, seat: 1, captureId: "cap-1", deviceId: "d", readings: [reading(1, "48"), reading(2, "7")]),
            ReadingBatchDoc(ticketId: testTicketId, seat: 1, captureId: "cap-old", deviceId: "d", readings: [reading(1, "99")]),
            ReadingBatchDoc(ticketId: testTicketId, seat: 2, captureId: "cap-1", deviceId: "d", readings: [reading(1, "98")]),
            ReadingBatchDoc(ticketId: "OTRO0001", seat: 1, captureId: "cap-1", deviceId: "d", readings: [reading(1, "97")]),
        ]
        var ticket = testTicket
        let q = testTicket.content.questions
        ticket.content.questions = [q[2], q[0], q[4], q[1], q[3]]
        ticket.content.language = .en
        let got = queueSlip(id: firstId, slip: slip, ticket: ticket, batches: batches)
        #expect(got.id == firstId)
        #expect(got.slip == slip)
        #expect(got.types == testTypes)
        #expect(got.language == .en)
        #expect(got.readings == [reading(1, "48"), reading(2, "7")])
    }
}

// MARK: - Pacer (web/test/pacer.test.ts)

/// A clock that writes down every wait and returns at once, without moving the time: the test moves it.
private final class RecordingClock: EngineClock, @unchecked Sendable {
    private let lock = NSLock()
    private var t: Double = 1_000
    private var _sleeps: [Double] = []

    var sleeps: [Double] { lock.withLock { _sleeps } }
    func now() -> Double { lock.withLock { t } }
    func move(by ms: Double) { lock.withLock { t += ms } }
    func sleep(ms: Double) async { lock.withLock { _sleeps.append(ms) } }
}

@Suite struct PacerTests {
    @Test("la primera llamada a un modelo no espera")
    func firstCallDoesNotWait() async {
        let clock = RecordingClock()
        await Pacer(clock: clock).wait(for: M35)
        #expect(clock.sleeps.isEmpty)
    }

    @Test("la segunda llamada al mismo modelo espera hasta 4000 ms después de la primera")
    func secondCallWaitsUntilFourSecondsAfterTheFirst() async {
        let clock = RecordingClock()
        let pacer = Pacer(clock: clock)
        await pacer.wait(for: M35)
        clock.move(by: 1_500)
        await pacer.wait(for: M35)
        #expect(modelMinIntervalMs == 4_000)
        #expect(clock.sleeps == [2_500])
    }

    @Test("otro modelo no espera")
    func anotherModelDoesNotWait() async {
        let clock = RecordingClock()
        let pacer = Pacer(clock: clock)
        await pacer.wait(for: M35)
        await pacer.wait(for: M31)
        #expect(clock.sleeps.isEmpty)
    }

    @Test("si ya pasaron 4000 ms no espera")
    func noWaitOnceFourSecondsPassed() async {
        let clock = RecordingClock()
        let pacer = Pacer(clock: clock)
        await pacer.wait(for: M35)
        clock.move(by: 4_000)
        await pacer.wait(for: M35)
        #expect(clock.sleeps.isEmpty)
    }

    @Test("tres llamadas a la vez al mismo modelo empiezan a 0, 4000 y 8000 ms")
    func threeCallsAtOnceStartFourSecondsApart() async {
        let clock = RecordingClock()
        let pacer = Pacer(clock: clock)
        async let a: Void = pacer.wait(for: "m")
        async let b: Void = pacer.wait(for: "m")
        async let c: Void = pacer.wait(for: "m")
        _ = await (a, b, c)
        #expect(clock.sleeps.sorted() == [4_000, 8_000])
    }

    @Test("el intervalo se puede cambiar")
    func theIntervalCanChange() async {
        let clock = RecordingClock()
        let pacer = Pacer(clock: clock, minIntervalMs: 1_000)
        await pacer.wait(for: "m")
        await pacer.wait(for: "m")
        #expect(clock.sleeps == [1_000])
    }
}
