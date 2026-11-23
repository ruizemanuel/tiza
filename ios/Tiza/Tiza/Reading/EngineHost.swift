import Foundation
import Observation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "reading")

/// This iPhone's reading engine, as useEngine in web/src/app/reading/useEngine.ts without the local reading, the tabs
/// and the demo (plan D5: the iPhone reads only in the cloud).
///
/// - TizaCore's engineHostStep decides each step: the engine runs while there is a user, their settings and Remote
///   Config have arrived, and the app is not in the background (inactive, as with Control Center or a system alert,
///   keeps it running). It stops in the background and on signing out. An engine runs once, so each start makes a new
///   one, with a new store (ruling R9b).
/// - The engine is poked when the connection, the preference or the configuration changes, when the computer's
///   24-hour window starts or ends (the host steps again at its end, `wakeAt`), and when a capture of the queue changes.
/// - Every engine takes its models' turns on `AppPacer.shared`, so the 4 s between two calls to a model (R4) hold
///   across engines.
/// - `routing()` is TizaCore's iosRouting: the preference (Only my devices until the settings arrive), the project's
///   switches, `deviceCanReadLocal` always false (ruling R9c), whether a computer read in the last 24 hours, and the
///   connection of `Connectivity.onlineNow`, which is already false when `confirmUnreachable()` gives true and stays so
///   until the connection is back.
/// - "Read now in the cloud" marks a ticket in memory for this session of the app and this user.
/// - It logs each start, stop and change of recipe (category `reading`).
@MainActor @Observable final class EngineHost {
    /// The engine's last progress; nil while it does not run.
    private(set) var progress: EngineProgress?
    /// The tickets sent to the cloud with "Read now in the cloud".
    private(set) var forcedTickets: Set<String> = []
    private(set) var inputs = EngineHostInputs.none
    /// Whether a computer that reads locally was active in the last 24 hours, as of the last step: the read page
    /// shows the same recipe as the engine's, and changes with it when the window ends.
    private(set) var computerActive = false

    @ObservationIgnored private let deviceId: String
    @ObservationIgnored private let connectivity: Connectivity
    @ObservationIgnored private let client = FirebaseModelClient()
    @ObservationIgnored private let shared: EngineShared
    @ObservationIgnored private var engine: ReadingEngine?
    @ObservationIgnored private var engineUid: String?
    /// Goes up with each start and stop: the progress of an older engine does not count.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var loggedRecipe: RecipeDecision?
    /// False until the first step: the first one has no previous inputs.
    @ObservationIgnored private var stepped = false
    /// The step at the end of the computer's window.
    @ObservationIgnored private var wakeTask: Task<Void, Never>?

    init(deviceId: String, connectivity: Connectivity) {
        self.deviceId = deviceId
        self.connectivity = connectivity
        shared = EngineShared(deviceId: deviceId)
    }

    /// The routing input of now, without "Read now in the cloud", as the read page's recipe sees it: with the
    /// computer's flag of the last step, so the page changes when the host pokes the engine.
    func routing(now: Double) -> RoutingInput {
        var r = iosRouting(
            preference: inputs.settingsLoaded ? inputs.preference : nil, config: inputs.config, devices: inputs.devices,
            deviceId: deviceId, online: inputs.online, forceCloud: false, now: now)
        r.localReaderActiveWithin24h = computerActive
        return r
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

    func update(_ next: EngineHostInputs) {
        guard !stepped || next != inputs else { return }
        step(to: next)
    }

    /// One step of engineHostStep: start, stop or poke the engine, and the next step by time alone.
    private func step(to next: EngineHostInputs) {
        let now = epochMilliseconds()
        let previous = stepped ? inputs : nil
        let s = engineHostStep(from: previous, computerWasActive: computerActive, to: next, deviceId: deviceId, now: now)
        stepped = true
        if next.uid != previous?.uid {
            forcedTickets = []
            shared.setForced([])
        }
        inputs = next
        if computerActive != s.computerActive { computerActive = s.computerActive }
        shared.set(preference: next.settingsLoaded ? next.preference : nil, config: next.config, devices: next.devices)

        if engine != nil && engineUid != s.runFor { stopEngine() }
        if let uid = s.runFor, engine == nil {
            startEngine(uid: uid)
        } else if s.poke {
            poke()
        }
        scheduleWake(at: s.wakeAt, now: now)
        logRecipe()
    }

    /// Steps again with the same inputs at `at`, the end of the computer's window: a lapse by time alone changes the
    /// recipe, and nothing else would tell the engine.
    private func scheduleWake(at: Double?, now: Double) {
        wakeTask?.cancel()
        wakeTask = nil
        guard let at else { return }
        wakeTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(max(0, at - now)))
            guard !Task.isCancelled, let self else { return }
            step(to: inputs)
        }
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
            onProgress: { p in Task { @MainActor in self.progressArrived(p, generation: mine) } },
            pacer: AppPacer.shared)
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

/// The turns of the models for the whole app (R4: at least 4 s between two calls to one model from this device). It
/// outlives the engines, so a new engine after the background still waits for the last call of the one before.
enum AppPacer {
    static let shared = Pacer(clock: SystemEngineClock())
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

    func saveAttempts(
        slipId: String, captureId: String, log: AttemptLog, exhaustedBoxes: [Int], touched: [String]
    ) async throws {
        try await base.saveAttempts(
            slipId: slipId, captureId: captureId, log: log, exhaustedBoxes: exhaustedBoxes, touched: touched)
    }
}
