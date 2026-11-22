import Foundation
import Network
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "connectivity")

/// The connection of the app: one signal for everything that asks "is there a connection?" (plan D6, the semantics
/// of web/src/data/connectivity.ts). `online = NWPath.status == .satisfied && !unreachable`.
///
/// - A call that fails with what looks like a network failure (`isNetworkFailure`) asks `confirmUnreachable()`, which
///   probes the project's Hosting at once (`https://<PROJECT_ID>.web.app/__/firebase/init.json`, any HTTP response
///   means it got there). If the probe does not get there, the session is `unreachable` and the call was not an
///   attempt; if it does, the failure was not the connection's.
/// - Once `unreachable`, only evidence clears it: a probe that gets there, or a call that reached the server
///   (`reached()`). A new satisfied path from `NWPathMonitor` does not clear it by itself: it starts a probe at once.
///   Otherwise the probe waits 15 s, 30 s and then 60 s between tries (`probeDelay`), with a 10 s limit each, in an
///   ephemeral `URLSession` without a cache. So the reading engine never retries in a tight loop.
actor Connectivity {
    private let probeURL: URL?
    private let session: URLSession
    private let monitor = NWPathMonitor()

    /// Assumed until the monitor's first report, which comes right after it starts.
    private var pathSatisfied = true
    private var unreachable = false
    /// Goes up with each change of `unreachable`: the answer of an older probe does not count.
    private var episode = 0
    private var attempt = 0
    private var probeTask: Task<Void, Never>?
    private var listeners: [UUID: AsyncStream<Bool>.Continuation] = [:]
    private var announced = true

    var online: Bool { pathSatisfied && !unreachable }

    /// `online` as of the last change, readable at once from any thread: the reading engine's `routing()` is
    /// synchronous, and once `confirmUnreachable()` has returned true this is already false, until the connection is
    /// back (the engine's contract, ruling R9b). The stream of `updates()` reaches the main actor later.
    nonisolated var onlineNow: Bool { snapshot.withLock { $0 } }
    private nonisolated let snapshot = OSAllocatedUnfairLock(initialState: true)

    init(projectID: String?) {
        probeURL = projectID.flatMap { URL(string: "https://\($0).web.app/__/firebase/init.json") }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 10
        session = URLSession(configuration: configuration)

        // The monitor's reports go through one stream, so they are applied in order.
        let (paths, continuation) = AsyncStream.makeStream(of: Bool.self)
        monitor.pathUpdateHandler = { path in continuation.yield(path.status == .satisfied) }
        monitor.start(queue: DispatchQueue(label: "app.tiza.connectivity"))
        Task { [weak self] in
            for await satisfied in paths { await self?.pathChanged(satisfied) }
        }
    }

    /// The current value, then each change.
    func updates() -> AsyncStream<Bool> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: Bool.self, bufferingPolicy: .bufferingNewest(1))
        continuation.yield(online)
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeListener(id) }
        }
        listeners[id] = continuation
        return stream
    }

    /// A call failed with what looks like a network failure: probes now. True if the probe does not get there (the
    /// session stays without connection), and also if it was already without one; false if it gets there. Without a
    /// path there is nothing to probe: the session is marked unreachable all the same, so the next satisfied path
    /// probes at once and does not turn `online` back on by itself.
    func confirmUnreachable() async -> Bool {
        if unreachable { return true }
        if !pathSatisfied {
            markUnreachable()
            return true
        }
        if await probe() { return false }
        markUnreachable()
        return true
    }

    /// A call reached the server: the session has a connection again.
    func reached() {
        clear()
    }

    // MARK: - State

    private func pathChanged(_ satisfied: Bool) {
        pathSatisfied = satisfied
        if satisfied && unreachable { scheduleProbe(afterMs: 0) }
        announce()
    }

    private func markUnreachable() {
        guard !unreachable else { return }
        unreachable = true
        episode += 1
        attempt = 0
        log.info("unreachable: the probe did not get to the server")
        scheduleProbe(afterMs: probeDelay(attempt: attempt))
        announce()
    }

    private func clear() {
        guard unreachable else { return }
        unreachable = false
        episode += 1
        probeTask?.cancel()
        probeTask = nil
        log.info("reachable again")
        announce()
    }

    /// Replaces any pending or running probe of this cut with one in `ms`.
    private func scheduleProbe(afterMs ms: Double) {
        probeTask?.cancel()
        let mine = episode
        probeTask = Task { [weak self] in
            if ms > 0 {
                do { try await Task.sleep(for: .milliseconds(Int(ms))) } catch { return }
            }
            await self?.probeOnce(mine)
        }
    }

    private func probeOnce(_ mine: Int) async {
        guard mine == episode, unreachable else { return }
        // Without a path there is nothing to probe: the next satisfied path starts a probe.
        let reachedServer = pathSatisfied ? await probe() : false
        // A newer probe replaced this one (a new path), or the cut ended meanwhile.
        guard !Task.isCancelled, mine == episode, unreachable else { return }
        if reachedServer {
            clear()
            return
        }
        attempt += 1
        scheduleProbe(afterMs: probeDelay(attempt: attempt))
    }

    /// True if the probe URL answered anything, whatever its HTTP status; false if the request failed or timed out.
    private func probe() async -> Bool {
        guard let probeURL else { return false }
        let request = URLRequest(url: probeURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 10)
        do {
            _ = try await session.data(for: request)
            return true
        } catch {
            return false
        }
    }

    private func announce() {
        let value = online
        snapshot.withLock { $0 = value }
        guard value != announced else { return }
        announced = value
        for listener in listeners.values { listener.yield(value) }
    }

    private func removeListener(_ id: UUID) {
        listeners[id] = nil
    }
}
