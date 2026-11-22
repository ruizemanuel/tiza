import Foundation
@testable import TizaCore

// A manual EngineClock for the reading engine tests, the counterpart of the fake clock in web/test/engine.test.ts:
// time moves only when a test advances it, and `sleep` waits for that. Besides the engine's sleeps it keeps two other
// things a test schedules: gates (a store call or a model call parked until the test opens it) and timers (harness
// callbacks, such as the connectivity probe, which the test runs itself when their time comes, on its own task).
//
// Every engine task that waits on this clock or on one of its gates is counted (`parked`), and every change bumps
// `revision`. With the engine's own counts (EngineActivity) that tells a test, without timing anything, when the engine
// has nothing left to do before the clock moves: see `Harness.settle()` in ReadingEngineTests.swift. Only engine tasks
// may wait on the clock or a gate; a test never does.

/// A place where the fakes park an engine task until the test opens it.
struct Gate: Sendable {
    fileprivate let clock: TestClock
    fileprivate let id: Int

    /// Returns at once if the gate is open; otherwise waits until `open()`.
    func wait() async {
        await clock.waitOnGate(id)
    }

    /// Lets every waiting task go, and the ones that come later.
    func open() {
        clock.openGate(id)
    }
}

final class TestClock: EngineClock, @unchecked Sendable {
    private struct Sleeper {
        let id: Int
        let at: Double
        let continuation: CheckedContinuation<Void, Never>
    }

    private struct Timer {
        let id: Int
        let at: Double
        let action: @Sendable () -> Void
    }

    private let lock = NSLock()
    private var t: Double
    private var sleepers: [Sleeper] = []
    /// Sleeps cancelled before they were registered.
    private var cancelled: Set<Int> = []
    private var timers: [Timer] = []
    private var gateWaiters: [Int: [CheckedContinuation<Void, Never>]] = [:]
    private var openGates: Set<Int> = []
    private var lastId = 0
    private var revision = 0

    init(_ start: Double) {
        t = start
    }

    func now() -> Double {
        lock.withLock { t }
    }

    /// Waits until the test moves the clock to `now + max(0, ms)`; a cancelled sleep returns at once.
    func sleep(ms: Double) async {
        let id = lock.withLock {
            lastId += 1
            return lastId
        }
        await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                let resumeNow = lock.withLock {
                    if cancelled.remove(id) != nil { return true }
                    sleepers.append(Sleeper(id: id, at: t + max(0, ms), continuation: continuation))
                    revision += 1
                    return false
                }
                if resumeNow { continuation.resume() }
            }
        } onCancel: {
            let sleeper: Sleeper? = lock.withLock {
                guard let index = sleepers.firstIndex(where: { $0.id == id }) else {
                    cancelled.insert(id)
                    return nil
                }
                revision += 1
                return sleepers.remove(at: index)
            }
            sleeper?.continuation.resume()
        }
    }

    // MARK: - Gates and timers

    func gate() -> Gate {
        lock.withLock {
            lastId += 1
            return Gate(clock: self, id: lastId)
        }
    }

    fileprivate func waitOnGate(_ id: Int) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let resumeNow = lock.withLock {
                if openGates.contains(id) { return true }
                gateWaiters[id, default: []].append(continuation)
                revision += 1
                return false
            }
            if resumeNow { continuation.resume() }
        }
    }

    fileprivate func openGate(_ id: Int) {
        let waiting: [CheckedContinuation<Void, Never>] = lock.withLock {
            openGates.insert(id)
            revision += 1
            return gateWaiters.removeValue(forKey: id) ?? []
        }
        for continuation in waiting { continuation.resume() }
    }

    /// Runs `action` on the test's task when the clock reaches `now + ms`. Returns its cancellation.
    @discardableResult
    func after(ms: Double, _ action: @escaping @Sendable () -> Void) -> @Sendable () -> Void {
        let id = lock.withLock {
            lastId += 1
            timers.append(Timer(id: lastId, at: t + max(0, ms), action: action))
            return lastId
        }
        return { [weak self] in
            guard let self else { return }
            self.lock.withLock { self.timers.removeAll { $0.id == id } }
        }
    }

    // MARK: - What the harness reads and moves

    /// The engine tasks waiting on the clock or a gate, and the count of changes so far.
    var counts: (parked: Int, revision: Int) {
        lock.withLock { (sleepers.count + gateWaiters.values.reduce(0) { $0 + $1.count }, revision) }
    }

    /// The earliest time a sleeper or a timer waits for.
    var nextDue: Double? {
        lock.withLock { (sleepers.map(\.at) + timers.map(\.at)).min() }
    }

    /// Moves the clock to `time` (never back) and lets every sleeper and timer due by then go; the timers run here,
    /// in the order of their time.
    func advance(to time: Double) {
        let (due, actions): ([Sleeper], [@Sendable () -> Void]) = lock.withLock {
            t = max(t, time)
            let due = sleepers.filter { $0.at <= t }
            sleepers.removeAll { $0.at <= t }
            let timersDue = timers.filter { $0.at <= t }.sorted { $0.at < $1.at }
            timers.removeAll { $0.at <= t }
            if !due.isEmpty { revision += 1 }
            return (due.sorted { $0.at < $1.at }, timersDue.map(\.action))
        }
        for sleeper in due { sleeper.continuation.resume() }
        for action in actions { action() }
    }
}
