import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "retention")

/// The image retention of the signed-in teacher on this iPhone (spec §8, plan D16): TizaCore's `runRetention` over
/// Firestore, with web/src/data/retention.ts's rules, `retentionDays` from the project's config and what this device
/// remembers in `UserDefaults` under `tiza.retention.<uid>`. It deletes only what the web's retention deletes: the
/// images of resolved slips whose date has come.
///
/// The session asks for a pass when the app opens and each time it comes back to the foreground; a pass runs at most
/// once an hour per user (TizaCore's `retentionDue`), one at a time, and only online. The hour counts while the app
/// lives: a fresh start of the app is an app open, and runs.
@MainActor final class RetentionRunner {
    private var lastRunAt: [String: Double] = [:]
    private var running: Set<String> = []

    func runIfDue(repo: FirestoreRepo, online: Bool, retentionDays: Int, policy: ConsensusPolicy) {
        let uid = repo.uid
        let now = epochMilliseconds()
        guard online, !running.contains(uid), retentionDue(lastRunAt: lastRunAt[uid], now: now) else { return }
        lastRunAt[uid] = now
        running.insert(uid)
        Task {
            let deleted = await runRetention(
                FirestoreRetentionStore(repo: repo, online: online), memo: retentionMemo(uid: uid, defaults: .standard),
                now: now, retentionDays: retentionDays, policy: policy, online: online)
            running.remove(uid)
            log.notice("retention: deleted the images of \(deleted) slips")
        }
    }
}

/// The retention store over the user's repository, as the web's firestoreRetentionStore. `online` is the session's
/// connection when the pass started: the transactions and the deletion need the server.
private struct FirestoreRetentionStore: RetentionStore {
    let repo: FirestoreRepo
    let online: Bool

    func slips() async throws -> [(id: String, doc: SlipDoc)] {
        try await repo.getAllSlips()
    }

    func ticket(_ ticketId: String) async throws -> TicketDoc? {
        try await repo.getTicket(ticketId)
    }

    func readings(_ ticketId: String) async throws -> [ReadingBatchDoc] {
        try await repo.getReadings(ticketId: ticketId)
    }

    func schedule(slipId: String, captureId: String, when: Double) async throws -> ScheduleResult {
        try await repo.scheduleImagesDeletion(slipId: slipId, captureId: captureId, when: when, online: online)
    }

    func deleteExpired(now: Double) async throws -> Int {
        try await repo.deleteExpiredImages(now: now, online: online)
    }
}
