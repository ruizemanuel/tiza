import FirebaseFirestore
import Foundation
import TizaCore
import os

/// The reading queue over the Firestore repository, as web/src/reading/firestoreStore.ts without the demo: a thin
/// adapter, since the rules are in the engine and in TizaCore's pure functions (queueSlip, readingOpen, leaseDecision).
///
/// - The queue: the user's classes → the approved tickets of each class → the slips and the reading batches of each
///   ticket. Every change of any of them builds the whole queue again. A ticket enters only once both of its listeners
///   (slips and readings) have answered once: otherwise a slip read long ago would show up without its readings and be
///   read again.
/// - While a slip may still lack a reading (readingOpen), a listener stays on `slipImages/{id}`: the offline cache keeps
///   the images of the slips to read (spec §6.4), and `loadImages` takes them from there.
/// - The listeners call back on the main queue (Firestore's default), so the queue's state lives on the main actor.
/// - A new store per engine: `stop()` of the engine removes every listener of the store.
final class FirestoreReadingStore: ReadingStore {
    private let repo: FirestoreRepo
    private let deviceId: String
    /// The session's connection now: the claims give `offline` at once without it.
    private let online: @Sendable () -> Bool
    private let watches = ImageWatches()
    /// Slip → the capture of the last claim taken and the claim this store last wrote on it: a renewal extends only that
    /// capture's, and a release drops only that claim, never a newer one of another engine of this device.
    private let claimed = OSAllocatedUnfairLock(initialState: [String: (captureId: String, claim: SlipClaim)]())
    /// The claims and renewals in flight. When the engine stops (its queue subscription ends) they are cancelled, so a
    /// lease waiting for this device's own capture gives up at once.
    private let leases = LeaseTasks()

    init(repo: FirestoreRepo, deviceId: String, online: @escaping @Sendable () -> Bool) {
        self.repo = repo
        self.deviceId = deviceId
        self.online = online
    }

    func subscribeQueue(_ onChange: @escaping @Sendable ([QueueSlip]) -> Void) -> @Sendable () -> Void {
        let feed = QueueFeed(repo: repo, watches: watches, onChange: onChange)
        Task { @MainActor in feed.start() }
        let leases = leases
        return {
            Task { @MainActor in feed.stop() }
            leases.stopAll()
        }
    }

    func loadImages(slipId: String, captureId: String) async throws -> SlipImagesDoc? {
        if let watched = await watches.images(slipId), sameText(watched.captureId, captureId) { return watched }
        guard let images = try await repo.getSlipImages(slipId), sameText(images.captureId, captureId) else { return nil }
        return images
    }

    func claim(slipId: String, captureId: String, now: Double) async throws -> ClaimResult {
        let (repo, deviceId, online) = (repo, deviceId, online())
        let outcome = try await leases.run {
            try await repo.lease(slipId: slipId, captureId: captureId, deviceId: deviceId, now: now, online: online)
        }
        if let claim = outcome.claim { claimed.withLock { $0[slipId] = (captureId, claim) } }
        return outcome.result
    }

    func renew(slipId: String, now: Double) async throws {
        guard let captureId = claimed.withLock({ $0[slipId]?.captureId }) else { return }
        let (repo, deviceId, online) = (repo, deviceId, online())
        let outcome = try await leases.run {
            try await repo.lease(slipId: slipId, captureId: captureId, deviceId: deviceId, now: now, online: online)
        }
        guard let claim = outcome.claim else { return }
        // Still this store's slip (no release came meanwhile): its token is the renewed claim.
        claimed.withLock { if $0[slipId] != nil { $0[slipId] = (captureId, claim) } }
    }

    /// Drops the claim this store wrote, and only that one. With none (it never claimed the slip), nothing to drop.
    func release(slipId: String) async throws {
        guard let mine = claimed.withLock({ $0.removeValue(forKey: slipId)?.claim }) else { return }
        try await repo.releaseClaim(slipId: slipId, mine: mine, online: online())
    }

    func append(_ batch: ReadingBatchDoc) async throws {
        try repo.appendReadings(batch)
    }

    func saveAttempts(
        slipId: String, captureId: String, log: AttemptLog, exhaustedBoxes: [Int], touched: [String]
    ) async throws {
        await repo.saveAttempts(
            slipId: slipId, captureId: captureId, log: log, exhaustedBoxes: exhaustedBoxes, touched: touched)
    }
}

/// Leases running in their own tasks, all cancelled at once by `stopAll()`; after it, a new one starts cancelled.
private final class LeaseTasks: Sendable {
    private struct State {
        var stopped = false
        var tasks: [UUID: Task<FirestoreRepo.LeaseOutcome, any Error>] = [:]
    }

    private let state = OSAllocatedUnfairLock(initialState: State())

    func run(_ body: @escaping @Sendable () async throws -> FirestoreRepo.LeaseOutcome) async throws
        -> FirestoreRepo.LeaseOutcome
    {
        let id = UUID()
        let task = Task { try await body() }
        let stopped = state.withLock {
            if !$0.stopped { $0.tasks[id] = task }
            return $0.stopped
        }
        if stopped { task.cancel() }
        defer { state.withLock { _ = $0.tasks.removeValue(forKey: id) } }
        return try await task.value
    }

    func stopAll() {
        let tasks = state.withLock { state in
            state.stopped = true
            let tasks = Array(state.tasks.values)
            state.tasks = [:]
            return tasks
        }
        for task in tasks { task.cancel() }
    }
}

/// JavaScript's `===` on strings: UTF-16 code units.
private func sameText(_ a: String, _ b: String) -> Bool {
    a.utf16.elementsEqual(b.utf16)
}

/// The listeners on `slipImages` of the slips that may still lack a reading, with what each one last saw.
@MainActor private final class ImageWatches {
    @MainActor private final class Watch {
        var registration: (any ListenerRegistration)?
        /// nil until it answers, or if the images do not exist or do not decode.
        var images: SlipImagesDoc?
    }

    private var watches: [String: Watch] = [:]

    nonisolated init() {}

    func images(_ slipId: String) -> SlipImagesDoc? {
        watches[slipId]?.images
    }

    /// Keeps a listener on exactly the slips of `queue` that may still lack a reading.
    func follow(_ queue: [QueueSlip], repo: FirestoreRepo) {
        let open = Set(queue.filter(readingOpen).map(\.id))
        for (id, watch) in watches where !open.contains(id) {
            watch.registration?.remove()
            watches[id] = nil
        }
        for id in open where watches[id] == nil {
            let watch = Watch()
            watch.registration = repo.subscribeSlipImages(id) { [weak watch] images in
                MainActor.assumeIsolated { watch?.images = images }
            }
            watches[id] = watch
        }
    }

    func stopAll() {
        for watch in watches.values { watch.registration?.remove() }
        watches = [:]
    }
}

/// One subscription to the queue: the listeners of classes, tickets, slips and readings, and the queue they build.
/// Started and stopped on the main actor; a stop that comes first leaves nothing to start.
@MainActor private final class QueueFeed {
    private struct TicketFeed {
        var registrations: [any ListenerRegistration]
        /// nil: that listener has not answered yet.
        var slips: [(id: String, doc: SlipDoc)]?
        var batches: [ReadingBatchDoc]?
    }

    private let repo: FirestoreRepo
    private let watches: ImageWatches
    private let onChange: @Sendable ([QueueSlip]) -> Void
    private var stopped = false
    private var classes: (any ListenerRegistration)?
    /// Class → its listener and its approved tickets by id.
    private var classFeeds: [String: (registration: any ListenerRegistration, approved: [String: TicketDoc])] = [:]
    private var ticketFeeds: [String: TicketFeed] = [:]

    nonisolated init(repo: FirestoreRepo, watches: ImageWatches, onChange: @escaping @Sendable ([QueueSlip]) -> Void) {
        self.repo = repo
        self.watches = watches
        self.onChange = onChange
    }

    func start() {
        guard !stopped, classes == nil else { return }
        classes = repo.subscribeClasses { [weak self] entries in
            MainActor.assumeIsolated { self?.classesArrived(Set(entries.map(\.id))) }
        }
    }

    func stop() {
        stopped = true
        classes?.remove()
        classes = nil
        for feed in classFeeds.values { feed.registration.remove() }
        for feed in ticketFeeds.values { feed.registrations.forEach { $0.remove() } }
        classFeeds = [:]
        ticketFeeds = [:]
        watches.stopAll()
    }

    private func classesArrived(_ ids: Set<String>) {
        guard !stopped else { return }
        for (id, feed) in classFeeds where !ids.contains(id) {
            feed.registration.remove()
            classFeeds[id] = nil
        }
        for id in ids where classFeeds[id] == nil {
            let registration = repo.subscribeTickets(classId: id) { [weak self] tickets in
                let approved = tickets.filter { $0.doc.status == .approved }
                MainActor.assumeIsolated { self?.ticketsArrived(classId: id, approved) }
            }
            classFeeds[id] = (registration, [:])
        }
        syncTickets()
        emit()
    }

    private func ticketsArrived(classId: String, _ approved: FirestoreRepo.Entries<TicketDoc>) {
        guard !stopped, classFeeds[classId] != nil else { return }
        classFeeds[classId]?.approved = Dictionary(approved.map { ($0.id, $0.doc) }, uniquingKeysWith: { first, _ in first })
        syncTickets()
        emit()
    }

    /// A slips and a readings listener for exactly the approved tickets.
    private func syncTickets() {
        let wanted = Set(classFeeds.values.flatMap { $0.approved.keys })
        for (id, feed) in ticketFeeds where !wanted.contains(id) {
            feed.registrations.forEach { $0.remove() }
            ticketFeeds[id] = nil
        }
        for id in wanted where ticketFeeds[id] == nil {
            let slips = repo.subscribeSlips(ticketId: id) { [weak self] entries in
                let slips = entries.map { (id: $0.id, doc: $0.doc) }
                MainActor.assumeIsolated { self?.slipsArrived(ticketId: id, slips) }
            }
            let readings = repo.subscribeReadings(ticketId: id) { [weak self] batches in
                MainActor.assumeIsolated { self?.batchesArrived(ticketId: id, batches) }
            }
            ticketFeeds[id] = TicketFeed(registrations: [slips, readings], slips: nil, batches: nil)
        }
    }

    private func slipsArrived(ticketId: String, _ slips: [(id: String, doc: SlipDoc)]) {
        guard !stopped, ticketFeeds[ticketId] != nil else { return }
        ticketFeeds[ticketId]?.slips = slips
        emit()
    }

    private func batchesArrived(ticketId: String, _ batches: [ReadingBatchDoc]) {
        guard !stopped, ticketFeeds[ticketId] != nil else { return }
        ticketFeeds[ticketId]?.batches = batches
        emit()
    }

    private func emit() {
        guard !stopped else { return }
        var queue: [QueueSlip] = []
        for feed in classFeeds.values {
            for (ticketId, ticket) in feed.approved {
                guard let tf = ticketFeeds[ticketId], let slips = tf.slips, let batches = tf.batches else { continue }
                for s in slips { queue.append(queueSlip(id: s.id, slip: s.doc, ticket: ticket, batches: batches)) }
            }
        }
        watches.follow(queue, repo: repo)
        onChange(queue)
    }
}
