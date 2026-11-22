import Foundation
import Observation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "reading")

/// This iPhone's reading engine, as useEngine in web/src/app/reading/useEngine.ts without the local reading, the tabs
/// and the demo (plan D5: the iPhone reads only in the cloud).
///
/// - It runs while there is a user, their settings and Remote Config have arrived, and the app is in the foreground;
///   it stops in the background and on signing out. An engine runs once, so each start makes a new one, with a new
///   store (ruling R9b).
/// - It pokes the engine when the connection, the preference, the configuration or the devices change, and when a
///   capture of the queue changes.
/// - `routing()` is TizaCore's iosRouting: the preference (Only my devices until the settings arrive), the project's
///   switches, `deviceCanReadLocal` always false (ruling R9c), whether a computer read in the last 24 hours, and the
///   connection of `Connectivity.onlineNow`, which is already false when `confirmUnreachable()` gives true and stays so
///   until the connection is back.
/// - "Read now in the cloud" marks a ticket in memory for this session of the app and this user.
/// - It logs each start, stop and change of recipe (category `reading`).
@MainActor @Observable final class EngineHost {
    /// What the host follows from the session.
    struct Inputs: Equatable {
        var uid: String?
        var foreground: Bool
        var settingsLoaded: Bool
        var preference: ImagePreference
        var config: TizaConfig
        var configLoaded: Bool
        var online: Bool
        /// The teacher's devices, by id.
        var devices: [String: DeviceDoc]

        static let none = Inputs(
            uid: nil, foreground: false, settingsLoaded: false, preference: .auto, config: .defaults, configLoaded: false,
            online: true, devices: [:])
    }

    /// The engine's last progress; nil while it does not run.
    private(set) var progress: EngineProgress?
    /// The tickets sent to the cloud with "Read now in the cloud".
    private(set) var forcedTickets: Set<String> = []
    private(set) var inputs = Inputs.none

    @ObservationIgnored private let deviceId: String
    @ObservationIgnored private let connectivity: Connectivity
    @ObservationIgnored private let client = FirebaseModelClient()
    @ObservationIgnored private let shared: EngineShared
    @ObservationIgnored private var engine: ReadingEngine?
    @ObservationIgnored private var engineUid: String?
    /// Goes up with each start and stop: the progress of an older engine does not count.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var loggedRecipe: RecipeDecision?

    init(deviceId: String, connectivity: Connectivity) {
        self.deviceId = deviceId
        self.connectivity = connectivity
        shared = EngineShared(deviceId: deviceId)
    }

    /// The routing input of now, without "Read now in the cloud", as the read page's recipe sees it.
    func routing(now: Double) -> RoutingInput {
        iosRouting(
            preference: inputs.settingsLoaded ? inputs.preference : nil, config: inputs.config, devices: inputs.devices,
            deviceId: deviceId, online: inputs.online, forceCloud: false, now: now)
    }

    func isForced(_ ticketId: String) -> Bool {
        forcedTickets.contains(ticketId)
    }

    /// "Read now in the cloud" for the ticket: its slips go to the cloud (chooseRecipe's rule 2) for the rest of this
    /// session. The read page writes the marks that re-arm the exhausted cloud keys.
    func forceCloud(ticketId: String) {
        forcedTickets.insert(ticketId)
        shared.setForced(forcedTickets)
        log.notice("read now in the cloud: ticket \(ticketId, privacy: .public)")
        poke()
    }

    func update(_ next: Inputs) {
        let previous = inputs
        guard next != previous else { return }
        inputs = next
        if next.uid != previous.uid {
            forcedTickets = []
            shared.setForced([])
        }
        shared.set(preference: next.settingsLoaded ? next.preference : nil, config: next.config, devices: next.devices)

        let shouldRun = next.uid != nil && next.settingsLoaded && next.configLoaded && next.foreground
        if engine != nil && (!shouldRun || engineUid != next.uid) { stopEngine() }
        if shouldRun, engine == nil, let uid = next.uid {
            startEngine(uid: uid)
        } else if next.preference != previous.preference || next.settingsLoaded != previous.settingsLoaded
            || next.config != previous.config || next.online != previous.online
            || computerActive(next) != computerActive(previous)
        {
            poke()
        }
        logRecipe()
    }

    /// Whether the devices make "Automatic" wait for the computer: a change of the device list itself (this iPhone's
    /// own heartbeat, every 5 minutes) changes nothing for the engine.
    private func computerActive(_ i: Inputs) -> Bool {
        iosRouting(
            preference: nil, config: i.config, devices: i.devices, deviceId: deviceId, online: i.online, forceCloud: false,
            now: epochMilliseconds()
        ).localReaderActiveWithin24h
    }

    // MARK: - The engine

    private func startEngine(uid: String) {
        generation += 1
        let mine = generation
        let shared = shared
        let connectivity = connectivity
        let clock = SystemEngineClock()
        let ref = EngineRef()
        let base = FirestoreReadingStore(
            repo: FirestoreRepo(uid: uid), deviceId: deviceId, online: { connectivity.onlineNow })
        let store = ObservedStore(base: base) { slips in
            if shared.recordQueue(slips) { ref.poke() }
        }
        let deps = EngineDeps(
            store: store, client: client, clock: clock, deviceId: deviceId,
            config: { shared.config },
            routing: { shared.routing(online: connectivity.onlineNow, now: clock.now()) },
            forceCloud: { shared.isForced(slipId: $0) },
            confirmUnreachable: { await connectivity.confirmUnreachable() },
            onReached: { Task { await connectivity.reached() } },
            // The host lives as long as the session; the engine holds it only until it ends.
            onProgress: { p in Task { @MainActor in self.progressArrived(p, generation: mine) } })
        let engine = ReadingEngine(deps)
        ref.set(engine)
        self.engine = engine
        engineUid = uid
        Task { await engine.start() }
        log.notice("engine start")
    }

    private func stopEngine() {
        guard let engine else { return }
        self.engine = nil
        engineUid = nil
        generation += 1
        progress = nil
        Task { await engine.stop() }
        log.notice("engine stop")
    }

    private func poke() {
        guard let engine else { return }
        Task { await engine.poke() }
    }

    private func progressArrived(_ p: EngineProgress, generation mine: Int) {
        guard mine == generation else { return }
        progress = p
    }

    private func logRecipe() {
        let recipe = chooseRecipe(routing(now: epochMilliseconds()))
        guard recipe != loggedRecipe else { return }
        loggedRecipe = recipe
        log.notice("recipe \(recipeName(recipe), privacy: .public)")
    }
}

private func recipeName(_ r: RecipeDecision) -> String {
    switch r {
    case .cloud: "cloud"
    case .wait(let why): "wait \(why.rawValue)"
    case .none: "none"
    case .local: "local"
    }
}

/// The engine's time: epoch milliseconds from the system clock, and sleeps that end early, without throwing, when
/// their task is cancelled (the engine's contract).
struct SystemEngineClock: EngineClock {
    func now() -> Double {
        Date().timeIntervalSince1970 * 1000
    }

    func sleep(ms: Double) async {
        guard ms > 0 else { return }
        try? await Task.sleep(for: .milliseconds(ms.isFinite ? ms : 3_600_000))
    }
}

/// What the engine's closures read, from any thread: the latest preference, configuration and devices, the tickets
/// sent to the cloud, and which ticket each slip of the queue belongs to.
private final class EngineShared: Sendable {
    private struct State {
        var preference: ImagePreference?
        var config = TizaConfig.defaults
        var devices: [String: DeviceDoc] = [:]
        var forced: Set<String> = []
        /// Slip → ticket, from the queue.
        var ticketOf: [String: String] = [:]
        /// The queue's slips with their captures, to tell a new capture.
        var captures = ""
    }

    private let state = OSAllocatedUnfairLock(initialState: State())
    private let deviceId: String

    init(deviceId: String) {
        self.deviceId = deviceId
    }

    var config: TizaConfig { state.withLock { $0.config } }

    func set(preference: ImagePreference?, config: TizaConfig, devices: [String: DeviceDoc]) {
        state.withLock {
            $0.preference = preference
            $0.config = config
            $0.devices = devices
        }
    }

    func setForced(_ tickets: Set<String>) {
        state.withLock { $0.forced = tickets }
    }

    func routing(online: Bool, now: Double) -> RoutingInput {
        let s = state.withLock { $0 }
        return iosRouting(
            preference: s.preference, config: s.config, devices: s.devices, deviceId: deviceId, online: online,
            forceCloud: false, now: now)
    }

    func isForced(slipId: String) -> Bool {
        state.withLock { s in s.ticketOf[slipId].map { s.forced.contains($0) } ?? false }
    }

    /// Notes the queue's tickets; true if its slips or their captures changed, as the web's poke on a new capture.
    func recordQueue(_ slips: [QueueSlip]) -> Bool {
        let captures = slips.map { "\($0.id):\($0.slip.captureId)" }.sorted().joined(separator: " ")
        return state.withLock {
            for q in slips { $0.ticketOf[q.id] = q.slip.ticketId }
            let changed = !$0.captures.utf16.elementsEqual(captures.utf16)
            $0.captures = captures
            return changed
        }
    }
}

/// The engine, for the store's callback, which is made before it.
private final class EngineRef: Sendable {
    private let engine = OSAllocatedUnfairLock<ReadingEngine?>(initialState: nil)

    func set(_ e: ReadingEngine) {
        engine.withLock { $0 = e }
    }

    func poke() {
        guard let e = engine.withLock({ $0 }) else { return }
        Task { await e.poke() }
    }
}

/// The store, telling `onQueue` each snapshot of the queue before the engine, as the web's useEngine: the engine
/// plans with the slips' tickets already known.
private struct ObservedStore: ReadingStore {
    let base: FirestoreReadingStore
    let onQueue: @Sendable ([QueueSlip]) -> Void

    func subscribeQueue(_ onChange: @escaping @Sendable ([QueueSlip]) -> Void) -> @Sendable () -> Void {
        let onQueue = onQueue
        return base.subscribeQueue { slips in
            onQueue(slips)
            onChange(slips)
        }
    }

    func loadImages(slipId: String, captureId: String) async throws -> SlipImagesDoc? {
        try await base.loadImages(slipId: slipId, captureId: captureId)
    }

    func claim(slipId: String, captureId: String, now: Double) async throws -> ClaimResult {
        try await base.claim(slipId: slipId, captureId: captureId, now: now)
    }

    func renew(slipId: String, now: Double) async throws {
        try await base.renew(slipId: slipId, now: now)
    }

    func release(slipId: String) async throws {
        try await base.release(slipId: slipId)
    }

    func append(_ batch: ReadingBatchDoc) async throws {
        try await base.append(batch)
    }

    func saveAttempts(slipId: String, captureId: String, log: AttemptLog, exhaustedBoxes: [Int]) async throws {
        try await base.saveAttempts(slipId: slipId, captureId: captureId, log: log, exhaustedBoxes: exhaustedBoxes)
    }
}
