import Foundation
import Testing
@testable import TizaCore

// The image retention (spec §8, plan D16) against the `retention` section of web.json, and one test per `it` of
// web/test/retention.test.ts, over an in-memory store: which slips count as resolved, which ones get their deletion
// date, what this device remembers, and that nothing runs offline. Then what has no web test of its own here: the
// decisions inside the repository's transactions (the web's repoFirestore.test.ts) and D16's hourly pace.

private let NOW = 1_763_700_000_000.0
private let policyOff = ConsensusPolicy(arbiterAutoAccept: false)
private let A = "gemini-3.1-flash-lite"
private let B = "gemini-3.5-flash-lite"
private let WHEN = NOW + 7 * dayMs

private func state(_ status: BoxStatus) -> BoxState {
    BoxState(status: status)
}

// MARK: - Slips, tickets and readings

private let TICKET = TicketDoc(
    content: TicketContent(
        topic: "Fractions", grade: "5", language: .en,
        questions: [
            Question(n: 1, prompt: "2 + 3 =", type: .integer, key: "5", acceptEquivalentFractions: false),
            Question(n: 2, prompt: "4 + 4 =", type: .integer, key: "8", acceptEquivalentFractions: false),
        ],
        misconceptions: [], errorMap: []),
    classId: "c1", status: .approved, layoutId: "T1", createdAt: 1, approvedAt: 2, generatedBy: nil,
    groupOverrides: [:], demo: false)

private func slip(_ ticketId: String, _ seat: Int, _ captureId: String) -> (id: String, doc: SlipDoc) {
    let doc = SlipDoc(
        ticketId: ticketId, seat: seat, captureId: captureId, capturedAt: Double(100 + seat), capturedBy: "dev-1",
        boxCount: 2, refined: true, cropFlags: [false, false], boxFit: [.box, .box], sample: false, claim: nil,
        attempts: SlipAttempts(captureId: captureId, log: [:], exhaustedBoxes: []), cloudRearm: nil)
    return (id: "\(ticketId)-\(seat)", doc: doc)
}

private func cloud(_ box: Int, _ raw: String, reversed: Bool, _ model: String) -> BoxReading {
    BoxReading(
        reading: Reading(
            readerId: reversed ? .cloudBoxesViewReversed : .cloudBoxesView, kind: .boxesView, source: .inCloud,
            model: model, raw: raw, at: 10),
        box: box)
}

/// The two cloud readings of the box, of different models: they agree if `b` is not given.
private func pair(_ box: Int, _ a: String, _ b: String? = nil) -> [BoxReading] {
    [cloud(box, a, reversed: false, A), cloud(box, b ?? a, reversed: true, B)]
}

private func arbiter(_ box: Int, _ raw: String) -> BoxReading {
    BoxReading(reading: Reading(readerId: .cloudArbiter, kind: .arbiter, source: .inCloud, model: B, raw: raw, at: 20), box: box)
}

private func teacher(_ box: Int, _ raw: String) -> BoxReading {
    BoxReading(reading: Reading(readerId: .teacher, kind: .teacher, source: .teacher, model: "teacher", raw: raw, at: 30), box: box)
}

private func batch(_ s: (id: String, doc: SlipDoc), _ readings: [BoxReading], captureId: String? = nil) -> ReadingBatchDoc {
    ReadingBatchDoc(
        ticketId: s.doc.ticketId, seat: s.doc.seat, captureId: captureId ?? s.doc.captureId, deviceId: "dev-1",
        readings: readings)
}

private struct StoreError: Error {
    let message: String
}

/// An in-memory store: it notes what it is asked and answers what the test sets.
private actor MemoryStore: RetentionStore {
    struct Calls: Equatable {
        var slips = 0
        var ticket: [String] = []
        var readings: [String] = []
        var schedule: [String] = []
        var when: [Double] = []
        var deleteExpired: [Double] = []
    }

    private let slipList: [(id: String, doc: SlipDoc)]
    private let tickets: [String: TicketDoc]
    private let batches: [ReadingBatchDoc]
    private let results: [String: ScheduleResult]
    private let failingSchedules: Set<String>
    private let failingReadings: Set<String>
    private let deleted: Int
    private(set) var calls = Calls()

    init(
        slips: [(id: String, doc: SlipDoc)], tickets: [String: TicketDoc], batches: [ReadingBatchDoc],
        results: [String: ScheduleResult] = [:], failingSchedules: Set<String> = [], failingReadings: Set<String> = [],
        deleted: Int = 0
    ) {
        slipList = slips
        self.tickets = tickets
        self.batches = batches
        self.results = results
        self.failingSchedules = failingSchedules
        self.failingReadings = failingReadings
        self.deleted = deleted
    }

    func slips() async throws -> [(id: String, doc: SlipDoc)] {
        calls.slips += 1
        return slipList
    }

    func ticket(_ ticketId: String) async throws -> TicketDoc? {
        calls.ticket.append(ticketId)
        return tickets[ticketId]
    }

    func readings(_ ticketId: String) async throws -> [ReadingBatchDoc] {
        calls.readings.append(ticketId)
        if failingReadings.contains(ticketId) { throw StoreError(message: "sin red") }
        return batches.filter { $0.ticketId == ticketId }
    }

    func schedule(slipId: String, captureId: String, when: Double) async throws -> ScheduleResult {
        calls.schedule.append("\(slipId)@\(captureId)")
        calls.when.append(when)
        if failingSchedules.contains(slipId) { throw StoreError(message: "permiso") }
        return results[slipId] ?? .scheduled
    }

    func deleteExpired(now: Double) async throws -> Int {
        calls.deleteExpired.append(now)
        return deleted
    }
}

/// A memo in memory: it loads `initial` and keeps what was saved, sorted.
private final class MemoryMemo: RetentionMemo, @unchecked Sendable {
    private let lock = NSLock()
    private let initial: [String]
    private var stored: [String]?

    init(_ initial: [String]) {
        self.initial = initial
    }

    var saved: [String]? { lock.withLock { stored } }

    func load() -> [String] { initial }

    func save(_ keys: [String]) {
        lock.withLock { stored = keys.sorted() }
    }
}

/// A defaults domain of its own for each test, removed at the end.
private func withDefaults(_ body: (UserDefaults) async throws -> Void) async throws {
    let suite = "tiza.tests.retention.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    try await body(defaults)
}

private struct RetentionVectors: Decodable {
    struct Case: Decodable {
        struct StateJSON: Decodable {
            let status: String
        }
        let name: String
        let states: [StateJSON]
        let expect: Bool
    }
    struct Section: Decodable {
        let resolvedForRetention: [Case]
    }
    let retention: Section
}

@Suite struct RetentionTests {
    // MARK: - Vectors

    @Test func resolvedForRetentionMatchesWeb() throws {
        let cases = try decodeVectors("web", as: RetentionVectors.self).retention.resolvedForRetention
        #expect(cases.count >= 11)
        for c in cases {
            let states = try c.states.map { BoxState(status: try #require(BoxStatus(rawValue: $0.status), "\(c.name)")) }
            #expect(resolvedForRetention(states) == c.expect, "\(c.name)")
        }
    }

    // MARK: - resolvedForRetention

    /// "cada estado resuelto, solo: sí" (each resolved status alone: yes)
    @Test func eachResolvedStatusAloneIsResolved() {
        for status: BoxStatus in [.accepted, .blank, .arbitrated, .reviewed] {
            #expect(resolvedForRetention([state(status)]), "\(status)")
        }
    }

    /// "cada estado sin resolver, solo: no" (each unresolved status alone: no)
    @Test func eachUnresolvedStatusAloneIsNot() {
        for status: BoxStatus in [.pending, .disputed, .needsReview] {
            #expect(!resolvedForRetention([state(status)]), "\(status)")
        }
    }

    /// "todos tienen que estar resueltos; una tira sin casilleros no cuenta"
    /// (all must be resolved; a slip without boxes does not count)
    @Test func everyBoxMustBeResolvedAndASlipWithoutBoxesIsNot() {
        #expect(resolvedForRetention([state(.accepted), state(.blank), state(.reviewed), state(.arbitrated)]))
        #expect(!resolvedForRetention([state(.accepted), state(.pending)]))
        #expect(!resolvedForRetention([state(.reviewed), state(.needsReview)]))
        #expect(!resolvedForRetention([]))
    }

    // MARK: - applyRetention: which slips get a date

    /// "fija la fecha a las tiras resueltas que no recuerda, recuerda lo programado o ya sin imágenes y borra lo
    /// vencido" (sets the date on the resolved slips it does not remember, remembers the scheduled or already
    /// imageless ones, and deletes the expired ones)
    @Test func schedulesResolvedSlipsRemembersSettledOnesAndDeletesExpired() async {
        let s1 = slip("T1", 1, "c1")  // accepted and blank: resolved
        let s2 = slip("T1", 2, "c2")  // the current capture has a pending box (the old one was resolved)
        let s3 = slip("T1", 3, "c3")  // remembered already: not looked at again
        let s4 = slip("T1", 4, "c4")  // another device set the date already
        let s5 = slip("T1", 5, "c5")  // offline: tried again later
        let s6 = slip("T1", 6, "c6")  // the images are gone
        let s7 = slip("T1", 7, "c7")  // the images are of another capture
        let s8 = slip("T1", 8, "c8")  // reviewed by the teacher
        let orphan = slip("T9", 1, "x1")  // its ticket is gone
        let resolved = { (s: (id: String, doc: SlipDoc)) in batch(s, pair(1, "5") + pair(2, "")) }
        let store = MemoryStore(
            slips: [s1, s2, s3, s4, s5, s6, s7, s8, orphan], tickets: ["T1": TICKET],
            batches: [
                resolved(s1),
                batch(s2, pair(1, "5") + pair(2, "8"), captureId: "old"),
                batch(s2, pair(1, "5") + [cloud(2, "8", reversed: false, A)]),
                resolved(s3), resolved(s4), resolved(s5), resolved(s6), resolved(s7),
                batch(s8, pair(1, "5", "6") + [teacher(1, "5")] + pair(2, "8")),
                resolved(orphan),
            ],
            results: ["T1-4": .alreadyScheduled, "T1-5": .notNow, "T1-6": .missing, "T1-7": .otherCapture], deleted: 2)
        // What is remembered of a slip that is gone, or of an earlier capture, is forgotten.
        let memo = MemoryMemo(["T1-3@c3", "T1-1@old", "T1-99@c99"])

        #expect(await applyRetention(store, memo: memo, now: NOW, retentionDays: 7, policy: policyOff) == 2)
        let calls = await store.calls
        #expect(calls.schedule == ["T1-1@c1", "T1-4@c4", "T1-5@c5", "T1-6@c6", "T1-7@c7", "T1-8@c8"])
        #expect(calls.when == Array(repeating: WHEN, count: 6))
        #expect(memo.saved == ["T1-1@c1", "T1-3@c3", "T1-4@c4", "T1-6@c6", "T1-8@c8"])
        // Each ticket is read once, not once per slip.
        #expect(calls.ticket == ["T1", "T9"])
        #expect(calls.readings == ["T1"])
        #expect(calls.deleteExpired == [NOW])
    }

    /// "programa exactamente las tiras que las pantallas (ticketSlips) muestran resueltas, con cada política"
    /// (schedules exactly the slips that the screens (ticketSlips) show as resolved, with each policy)
    @Test func schedulesExactlyTheSlipsTheScreensShowResolvedWithEachPolicy() async {
        let slips = (1...6).map { slip("T1", $0, "c\($0)") }
        let batches = [
            batch(slips[0], pair(1, "5") + pair(2, "8")),
            batch(slips[1], pair(1, "5", "6") + [arbiter(1, "5")] + pair(2, "8")),
            batch(slips[2], pair(1, "5", "6") + pair(2, "8")),
            batch(slips[3], pair(1, "5") + [cloud(2, "8", reversed: false, A)]),
            batch(slips[4], pair(1, "5", "6") + [teacher(1, "6")] + pair(2, "")),
            batch(slips[5], pair(1, "5") + pair(2, "8"), captureId: "old"),
        ]
        for policy in [ConsensusPolicy(arbiterAutoAccept: false), ConsensusPolicy(arbiterAutoAccept: true)] {
            let shown = ticketSlips(TICKET, slips: slips, batches: batches, policy: policy)
            let expected = shown.filter { resolvedForRetention($0.states) }.map { "\($0.id)@\($0.doc.captureId)" }
            let store = MemoryStore(slips: slips, tickets: ["T1": TICKET], batches: batches)
            _ = await applyRetention(store, memo: MemoryMemo([]), now: NOW, retentionDays: 7, policy: policy)
            #expect(await store.calls.schedule == expected, "arbiterAutoAccept \(policy.arbiterAutoAccept)")
        }
        // With both policies there are resolved and unresolved slips: the comparison says something.
        let on = ticketSlips(TICKET, slips: slips, batches: batches, policy: ConsensusPolicy(arbiterAutoAccept: true))
        #expect(on.filter { resolvedForRetention($0.states) }.map(\.id) == ["T1-1", "T1-2", "T1-5"])
    }

    /// "un ticket con todas sus tiras recordadas no se vuelve a leer"
    /// (a ticket with every slip remembered is not read again)
    @Test func aTicketWithEverySlipRememberedIsNotReadAgain() async {
        let s1 = slip("T1", 1, "c1")
        let store = MemoryStore(slips: [s1], tickets: ["T1": TICKET], batches: [batch(s1, pair(1, "5") + pair(2, "8"))])
        let memo = MemoryMemo(["T1-1@c1"])
        #expect(await applyRetention(store, memo: memo, now: NOW, retentionDays: 7, policy: policyOff) == 0)
        let calls = await store.calls
        #expect(calls.ticket.isEmpty)
        #expect(calls.readings.isEmpty)
        #expect(calls.schedule.isEmpty)
        #expect(memo.saved == ["T1-1@c1"])
        #expect(calls.deleteExpired == [NOW])
    }

    /// "la política decide si un casillero desempatado por el árbitro cuenta como resuelto"
    /// (the policy decides whether a box settled by the arbiter counts as resolved)
    @Test func thePolicyDecidesWhetherAnArbitratedBoxCounts() async {
        let s1 = slip("T1", 1, "c1")
        let batches = [batch(s1, pair(1, "5", "6") + [arbiter(1, "5")] + pair(2, "8"))]
        let off = MemoryStore(slips: [s1], tickets: ["T1": TICKET], batches: batches)
        _ = await applyRetention(off, memo: MemoryMemo([]), now: NOW, retentionDays: 7, policy: policyOff)
        #expect(await off.calls.schedule.isEmpty)
        let on = MemoryStore(slips: [s1], tickets: ["T1": TICKET], batches: batches)
        _ = await applyRetention(
            on, memo: MemoryMemo([]), now: NOW, retentionDays: 3, policy: ConsensusPolicy(arbiterAutoAccept: true))
        #expect(await on.calls.schedule == ["T1-1@c1"])
        #expect(await on.calls.when == [NOW + 3 * dayMs])
    }

    /// "una falla con una tira o un ticket va a la consola y no corta el resto: lo demás se programa y lo vencido se
    /// borra" (a failure with a slip or a ticket goes to the console and does not stop the rest: the others are
    /// scheduled and the expired ones deleted). Here the failures go to the system log, which the test does not read.
    @Test func aFailureWithASlipOrATicketDoesNotStopTheRest() async {
        let s1 = slip("T1", 1, "c1")
        let s2 = slip("T1", 2, "c2")
        let t2 = slip("T2", 1, "d1")
        let resolved = { (s: (id: String, doc: SlipDoc)) in batch(s, pair(1, "5") + pair(2, "8")) }
        let store = MemoryStore(
            slips: [s1, s2, t2], tickets: ["T1": TICKET, "T2": TICKET], batches: [resolved(s1), resolved(s2), resolved(t2)],
            failingSchedules: ["T1-1"], failingReadings: ["T2"], deleted: 1)
        let memo = MemoryMemo([])
        #expect(await applyRetention(store, memo: memo, now: NOW, retentionDays: 7, policy: policyOff) == 1)
        #expect(await store.calls.schedule == ["T1-1@c1", "T1-2@c2"])
        #expect(await store.calls.readings == ["T1", "T2"])
        #expect(memo.saved == ["T1-2@c2"])
        #expect(await store.calls.deleteExpired == [NOW])
    }

    // MARK: - retentionMemo: what this device remembers, per user

    /// "guarda y lee por usuario; sin nada guardado o con algo roto, vacío"
    /// (saves and reads per user; with nothing saved or with something broken, empty)
    @Test func theMemoSavesAndReadsPerUserAndStartsEmptyWhenBroken() async throws {
        try await withDefaults { defaults in
            retentionMemo(uid: "u1", defaults: defaults).save(["T1-1@c1"])
            #expect(retentionMemo(uid: "u1", defaults: defaults).load() == ["T1-1@c1"])
            #expect(defaults.stringArray(forKey: "tiza.retention.u1") == ["T1-1@c1"], "under tiza.retention.<uid>")
            #expect(retentionMemo(uid: "u2", defaults: defaults).load().isEmpty)
            defaults.set("{roto", forKey: "tiza.retention.u3")
            #expect(retentionMemo(uid: "u3", defaults: defaults).load().isEmpty)
            defaults.set(["a@b", 7] as [Any], forKey: "tiza.retention.u4")
            #expect(retentionMemo(uid: "u4", defaults: defaults).load() == ["a@b"])
        }
    }

    // MARK: - runRetention

    /// "lee las tiras del usuario, programa con el repositorio, recuerda en localStorage y borra lo vencido" (reads the
    /// user's slips, schedules with the repository, remembers in localStorage and deletes the expired ones): here
    /// over the in-memory store, remembering in UserDefaults.
    @Test func runRetentionSchedulesRemembersAndDeletes() async throws {
        try await withDefaults { defaults in
            let s1 = slip("T1", 1, "c1")
            let store = MemoryStore(
                slips: [s1], tickets: ["T1": TICKET], batches: [batch(s1, pair(1, "5") + pair(2, "8"))], deleted: 3)
            let memo = retentionMemo(uid: "u1", defaults: defaults)
            #expect(await runRetention(store, memo: memo, now: NOW, retentionDays: 7, policy: policyOff, online: true) == 3)
            var calls = await store.calls
            #expect(calls.slips == 1)
            #expect(calls.ticket == ["T1"])
            #expect(calls.readings == ["T1"])
            #expect(calls.schedule == ["T1-1@c1"])
            #expect(calls.when == [WHEN])
            #expect(calls.deleteExpired == [NOW])
            #expect(retentionMemo(uid: "u1", defaults: defaults).load() == ["T1-1@c1"])

            // The next time, that capture does not ask for its images again.
            _ = await runRetention(
                store, memo: retentionMemo(uid: "u1", defaults: defaults), now: NOW + 1, retentionDays: 7,
                policy: policyOff, online: true)
            calls = await store.calls
            #expect(calls.schedule == ["T1-1@c1"])
            #expect(calls.deleteExpired == [NOW, NOW + 1])
        }
    }

    /// "sin conexión no lee ni borra nada" (offline it reads and deletes nothing)
    @Test func runRetentionOfflineReadsAndDeletesNothing() async {
        let s1 = slip("T1", 1, "c1")
        let store = MemoryStore(slips: [s1], tickets: ["T1": TICKET], batches: [batch(s1, pair(1, "5") + pair(2, "8"))])
        let memo = MemoryMemo([])
        #expect(await runRetention(store, memo: memo, now: NOW, retentionDays: 7, policy: policyOff, online: false) == 0)
        #expect(await store.calls == MemoryStore.Calls())
        #expect(memo.saved == nil)
    }

    // MARK: - Without a web test here

    /// The decisions inside the repository's transactions, as the web's scheduleImagesDeletion and
    /// deleteExpiredImages take them (web/test/repoFirestore.test.ts): never a date over another one, never the images
    /// of another capture, and a date is a number (a boolean is not).
    @Test func theImageTransactionsDecideAsTheWebRepository() {
        #expect(scheduleDecision(nil, captureId: "c1") == .missing)
        #expect(scheduleDecision(["captureId": "c2", "deleteAfter": NSNull()], captureId: "c1") == .otherCapture)
        #expect(scheduleDecision(["deleteAfter": NSNull()], captureId: "c1") == .otherCapture)
        #expect(scheduleDecision(["captureId": "c1", "deleteAfter": NSNumber(value: 5)], captureId: "c1") == .alreadyScheduled)
        #expect(scheduleDecision(["captureId": "c1", "deleteAfter": NSNull()], captureId: "c1") == .scheduled)
        #expect(scheduleDecision(["captureId": "c1"], captureId: "c1") == .scheduled)
        #expect(scheduleDecision(["captureId": "c1", "deleteAfter": true], captureId: "c1") == .scheduled)
        // By code units, as the web's !==: a canonically equivalent capture id is another capture.
        #expect(scheduleDecision(["captureId": "e\u{301}"], captureId: "\u{E9}") == .otherCapture)

        #expect(!imagesExpired(nil, now: NOW))
        #expect(!imagesExpired(["deleteAfter": NSNull()], now: NOW))
        #expect(!imagesExpired(["deleteAfter": NSNumber(value: NOW + 1)], now: NOW))
        #expect(imagesExpired(["deleteAfter": NSNumber(value: NOW)], now: NOW))
        #expect(imagesExpired(["deleteAfter": NSNumber(value: Int64(NOW) - 1)], now: NOW))
        #expect(!imagesExpired(["deleteAfter": true], now: NOW))

        let update = SlipImagesDoc.deleteAfterUpdate(WHEN)
        #expect(Set(update.keys) == ["deleteAfter"])
        #expect((update["deleteAfter"] as? NSNumber)?.int64Value == Int64(WHEN), "an integer time, as the web writes it")
    }

    /// Plan D16: at most once an hour.
    @Test func retentionRunsAtMostOnceAnHour() {
        #expect(retentionDue(lastRunAt: nil, now: NOW))
        #expect(!retentionDue(lastRunAt: NOW, now: NOW))
        #expect(!retentionDue(lastRunAt: NOW - 3_599_999, now: NOW))
        #expect(retentionDue(lastRunAt: NOW - 3_600_000, now: NOW))
        #expect(retentionDue(lastRunAt: NOW + 10, now: NOW), "a clock set back does not stop it for good")
    }
}
