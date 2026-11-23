import Foundation
import os

// Port of web/src/data/retention.ts: the retention of the slips' images (spec §8, plan D16). When every box of a slip
// is resolved, its images may be deleted `retentionDays` days later: the date goes in the images document
// (`deleteAfter`), only if it has none and it is of the current capture. A new capture replaces that document, with
// `deleteAfter: null`. The apps delete what is due when they open: a Firestore TTL policy would need a Timestamp, and
// `deleteAfter` is a number.
//
// Setting the date is a transaction that downloads the whole images document (up to 1 MiB). So this device remembers,
// per user, the captures already scheduled or without images (`slipId@captureId`), and does not ask for them again.
// What it remembers of a slip that is gone, or of an earlier capture, is forgotten. Keys and ids compare by UTF-16
// code units, as the web's Set and Map do.

private let log = Logger(subsystem: "app.tiza", category: "retention")

/// Plan D16: the app runs a retention pass at most once an hour.
public let retentionIntervalMs: Double = 3_600_000

/// Whether the slip is resolved for retention: every box accepted, blank, arbitrated or reviewed.
public func resolvedForRetention(_ states: [BoxState]) -> Bool {
    !states.isEmpty
        && states.allSatisfy { [.accepted, .blank, .arbitrated, .reviewed].contains($0.status) }
}

/// What scheduling a slip's image deletion did, as the web's ScheduleResult. `scheduled`: it set the date.
/// `alreadyScheduled`: it had one (of this device or another) and it was left as it was. `missing`: the images are
/// gone. `otherCapture`: they are of another capture. `notNow`: offline, or the server did not answer in time; nothing
/// was written, and it has to be tried again later.
public enum ScheduleResult: String, Sendable {
    case scheduled, alreadyScheduled = "already_scheduled", missing, otherCapture = "other_capture", notNow = "not_now"
}

/// What retention needs of the data: the app's over Firestore; the tests', in memory.
public protocol RetentionStore: Sendable {
    /// The slips of the user, only their metadata.
    func slips() async throws -> [(id: String, doc: SlipDoc)]
    func ticket(_ ticketId: String) async throws -> TicketDoc?
    func readings(_ ticketId: String) async throws -> [ReadingBatchDoc]
    func schedule(slipId: String, captureId: String, when: Double) async throws -> ScheduleResult
    func deleteExpired(now: Double) async throws -> Int
}

/// The captures this device no longer has to look at, as `slipId@captureId`.
public protocol RetentionMemo: Sendable {
    func load() -> [String]
    func save(_ keys: [String])
}

private func memoKey(_ slipId: String, _ captureId: String) -> String {
    "\(slipId)@\(captureId)"
}

/// What is worth remembering: it has a date (of this device or another), or it has no images left.
private let settled: [ScheduleResult] = [.scheduled, .alreadyScheduled, .missing]

/// Strings in the order they came in, without repeats by code units, as a JavaScript Set of strings.
private struct CodeUnitSet {
    private var seen: Set<[UInt16]> = []
    private(set) var elements: [String] = []

    init(_ strings: [String] = []) {
        for s in strings { insert(s) }
    }

    mutating func insert(_ s: String) {
        if seen.insert(Array(s.utf16)).inserted { elements.append(s) }
    }

    func contains(_ s: String) -> Bool {
        seen.contains(Array(s.utf16))
    }
}

/// The slips of a ticket whose current capture is resolved. The states are those of `ticketSlips`, the screens' own
/// function: a slip the screens show unresolved never gets its deletion scheduled.
private func resolvedSlips(
    _ ticket: TicketDoc, _ slips: [(id: String, doc: SlipDoc)], _ batches: [ReadingBatchDoc], _ policy: ConsensusPolicy
) -> [(id: String, doc: SlipDoc)] {
    ticketSlips(ticket, slips: slips, batches: batches, policy: policy)
        .filter { resolvedForRetention($0.states) }
        .map { (id: $0.id, doc: $0.doc) }
}

/// A retention pass: each resolved slip this device does not remember gets the deletion date `now + retentionDays`
/// days (`dayMs`, only if it has none), what is settled is remembered, and then the images that are due are deleted. Returns
/// how many it deleted. Each ticket is read once, and only if it has slips to look at. A failure with a ticket or a
/// slip goes to the log and does not stop the rest; one with the list of slips, or with the deletion, ends the pass
/// (nothing deleted, 0), as the web's rejection does.
public func applyRetention(
    _ store: any RetentionStore, memo: any RetentionMemo, now: Double, retentionDays: Int, policy: ConsensusPolicy
) async -> Int {
    let slips: [(id: String, doc: SlipDoc)]
    do {
        slips = try await store.slips()
    } catch {
        log.error("could not read the slips: \(String(describing: error), privacy: .private)")
        return 0
    }
    let current = CodeUnitSet(slips.map { memoKey($0.id, $0.doc.captureId) })
    var done = CodeUnitSet(memo.load().filter { current.contains($0) })
    let when = now + Double(retentionDays) * dayMs

    // By ticket, in the order the tickets first come, as the web's Map.
    var byTicket: [(ticketId: String, slips: [(id: String, doc: SlipDoc)])] = []
    var index: [[UInt16]: Int] = [:]
    for s in slips where !done.contains(memoKey(s.id, s.doc.captureId)) {
        let key = Array(s.doc.ticketId.utf16)
        if let i = index[key] {
            byTicket[i].slips.append(s)
        } else {
            index[key] = byTicket.count
            byTicket.append((ticketId: s.doc.ticketId, slips: [s]))
        }
    }

    for (ticketId, list) in byTicket {
        let resolved: [(id: String, doc: SlipDoc)]
        do {
            guard let ticket = try await store.ticket(ticketId) else { continue }
            resolved = resolvedSlips(ticket, list, try await store.readings(ticketId), policy)
        } catch {
            log.error(
                "could not read ticket \(ticketId, privacy: .public): \(String(describing: error), privacy: .private)")
            continue
        }
        for (id, doc) in resolved {
            do {
                if settled.contains(try await store.schedule(slipId: id, captureId: doc.captureId, when: when)) {
                    done.insert(memoKey(id, doc.captureId))
                }
            } catch {
                log.error(
                    "could not set the deletion date of \(id, privacy: .public): \(String(describing: error), privacy: .private)"
                )
            }
        }
    }
    memo.save(done.elements)
    do {
        return try await store.deleteExpired(now: now)
    } catch {
        log.error("could not delete the expired images: \(String(describing: error), privacy: .private)")
        return 0
    }
}

/// The retention of the user, as the web's runRetention: offline it does nothing and returns 0; otherwise
/// `applyRetention`.
public func runRetention(
    _ store: any RetentionStore, memo: any RetentionMemo, now: Double, retentionDays: Int, policy: ConsensusPolicy,
    online: Bool
) async -> Int {
    guard online else { return 0 }
    return await applyRetention(store, memo: memo, now: now, retentionDays: retentionDays, policy: policy)
}

/// What this device remembers for the user, in `defaults` under `tiza.retention.<uid>`, as a list of strings (the
/// web's localStorage entry). Without an entry, or with one that is not a list, it starts from nothing; what is not a
/// string is dropped.
public func retentionMemo(uid: String, defaults: UserDefaults) -> any RetentionMemo {
    DefaultsRetentionMemo(key: "tiza.retention.\(uid)", defaults: defaults)
}

/// UserDefaults is thread-safe (its documentation says so), though the SDK does not mark it Sendable.
private struct DefaultsRetentionMemo: RetentionMemo, @unchecked Sendable {
    let key: String
    let defaults: UserDefaults

    func load() -> [String] {
        (defaults.array(forKey: key) ?? []).compactMap { $0 as? String }
    }

    func save(_ keys: [String]) {
        defaults.set(keys, forKey: key)
    }
}

/// Plan D16: whether a pass is due, `retentionIntervalMs` after the last one. A last pass in the future (the clock
/// went back) does not hold the next one off.
public func retentionDue(lastRunAt: Double?, now: Double) -> Bool {
    guard let lastRunAt else { return true }
    return now < lastRunAt || now - lastRunAt >= retentionIntervalMs
}

// MARK: - The repository's transactions

/// What scheduleImagesDeletion's transaction does with the images document on the server (`data`, nil if it does not
/// exist), as the web's: `missing`; `otherCapture` if it is not of `captureId` (by code units); `alreadyScheduled` if
/// `deleteAfter` is a number; otherwise `scheduled`, and the transaction writes `SlipImagesDoc.deleteAfterUpdate`.
public func scheduleDecision(_ data: [String: Any]?, captureId: String) -> ScheduleResult {
    guard let data else { return .missing }
    guard let stored = stringField(data["captureId"]), codeUnitEqual(stored, captureId) else { return .otherCapture }
    return timeField(data["deleteAfter"]) == nil ? .scheduled : .alreadyScheduled
}

/// Whether deleteExpiredImages' transaction deletes the images document on the server: its `deleteAfter` is a number
/// no later than `now`, read again in the transaction in case a new capture replaced the document.
public func imagesExpired(_ data: [String: Any]?, now: Double) -> Bool {
    guard let deleteAfter = timeField(data?["deleteAfter"]) else { return false }
    return deleteAfter <= now
}

extension SlipImagesDoc {
    /// The update that sets the deletion date, as the web's `{ deleteAfter: when }`.
    public static func deleteAfterUpdate(_ when: Double) -> [String: Any] {
        ["deleteAfter": storedNumber(when)]
    }
}
