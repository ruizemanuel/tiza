import FirebaseFirestore
import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "firestore")

/// Every Firestore access of the app, under `users/{uid}/` with the web's paths and field names
/// (web/src/data/schema.ts). Documents are read and written only through TizaCore's codecs, never as hand-built
/// dictionaries.
///
/// - Writes go to the local cache at once and the repository does not wait for the server: its completion arrives
///   only with the server's answer, and a rejection goes to `WriteErrors`.
/// - Each subscription calls back on the main queue (Firestore's default) with the documents that decode, in the web's
///   order; one that does not decode is left out and logged. A listener that fails is logged and calls `onError`;
///   Firestore does not call it again.
/// - `Firestore` is not Sendable, so the repository keeps only the uid and asks for the shared instance on each call.
/// - Transactions (the reading queue's claims) read the server, not the cache, so they do not see what this device
///   wrote and the server has not confirmed. As the web's repo.ts: a claim looks at the cache first, and a release
///   waits first for the pending writes of its slip, with a limit. Offline, both give up at once.
struct FirestoreRepo: Sendable {
    /// Documents with their ids.
    typealias Entries<D> = [(id: String, doc: D)]
    /// The slips of a ticket with their ids and whether this device has writes of them the server has not confirmed.
    typealias SlipEntries = [(id: String, doc: SlipDoc, hasPendingWrites: Bool)]

    /// A document that exists but does not decode: reading it once does not take it as missing, so nothing overwrites
    /// it.
    struct UndecodableDocument: Error {
        let path: String
    }

    let uid: String

    // MARK: - Classes and tickets

    /// The class, read once: from the server, or from the cache when it cannot be reached (Firestore's default
    /// source); nil if it does not exist. Throws if it can be read from neither, or if it does not decode.
    func getClass(_ classId: String) async throws -> ClassDoc? {
        try once(await document("classes", classId).getDocument(), ClassDoc.init(data:))
    }

    /// Writes the class whole under `classId`, as the web's `createClass` with an id.
    func createClass(_ classId: String, _ c: ClassDoc) {
        let ref = document("classes", classId)
        ref.setData(c.data(), completion: WriteErrors.completion(op: "createClass", path: ref.path))
    }

    /// Replaces only the class's sealed roster. The server rejects it (to `WriteErrors`) if the class does not exist.
    func updateClassRoster(_ classId: String, _ roster: Data) {
        let ref = document("classes", classId)
        ref.updateData(
            ClassDoc.rosterUpdate(roster), completion: WriteErrors.completion(op: "updateClassRoster", path: ref.path))
    }

    /// The ticket, read once, as `getClass`.
    func getTicket(_ ticketId: String) async throws -> TicketDoc? {
        try once(await document("tickets", ticketId).getDocument(), TicketDoc.init(data:))
    }

    /// Writes the ticket whole under the 8 characters of its QR codes.
    func saveTicket(_ ticketId: String, _ t: TicketDoc) {
        let ref = document("tickets", ticketId)
        ref.setData(t.data(), completion: WriteErrors.completion(op: "saveTicket", path: ref.path))
    }

    /// The classes, newest first.
    func subscribeClasses(
        _ cb: @escaping @Sendable (Entries<ClassDoc>) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("classes").addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeClasses", error, onError) }
            cb(entries(snap, "classes", ClassDoc.init(data:)).sorted { newestFirst($0.id, $0.doc.createdAt, $1.id, $1.doc.createdAt) })
        }
    }

    /// The tickets of a class, newest first.
    func subscribeTickets(
        classId: String, _ cb: @escaping @Sendable (Entries<TicketDoc>) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("tickets").whereField("classId", isEqualTo: classId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeTickets", error, onError) }
            cb(entries(snap, "tickets", TicketDoc.init(data:)).sorted { newestFirst($0.id, $0.doc.createdAt, $1.id, $1.doc.createdAt) })
        }
    }

    /// The tickets of a class, read once, newest first: from the server, or from the cache when it cannot be reached.
    /// The notes read the approved ones before theirs, for each student's history.
    func getTickets(classId: String) async throws -> Entries<TicketDoc> {
        let snap = try await collection("tickets").whereField("classId", isEqualTo: classId).getDocuments()
        return entries(snap, "tickets", TicketDoc.init(data:)).sorted { newestFirst($0.id, $0.doc.createdAt, $1.id, $1.doc.createdAt) }
    }

    /// The ticket; nil if it does not exist or does not decode.
    func subscribeTicket(
        _ ticketId: String, _ cb: @escaping @Sendable (TicketDoc?) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        document("tickets", ticketId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeTicket", error, onError) }
            cb(decoded(snap, "tickets", TicketDoc.init(data:)))
        }
    }

    /// Moves a student of the ticket to `group`, or gives them back their automatic group with nil, as the web's
    /// setGroupOverride: only the entry `groupOverrides.<seat>`, by field path, so a move made meanwhile on another
    /// device for another student stays. The server rejects it (to `WriteErrors`) if the ticket does not exist.
    func setGroupOverride(ticketId: String, seat: Int, group: GroupKey?) {
        let ref = document("tickets", ticketId)
        let update = TicketDoc.groupOverrideUpdate(seat: seat, group: group)
        let value: Any = update.value ?? FieldValue.delete()
        ref.updateData(
            [FieldPath(update.path): value], completion: WriteErrors.completion(op: "setGroupOverride", path: ref.path))
    }

    /// An operation that needs the server and did not reach it: offline, or not within the limit (the web's
    /// NeedsConnectionError).
    struct NeedsConnectionError: Error {}

    /// What the transaction of `addMisconception` did: the new error's id, or why it added nothing.
    private enum MisconceptionOutcome {
        case added(String)
        case refused(NewMisconceptionError)
    }

    /// Adds a new error at the end of the ticket's errors, in a transaction, and gives its id (`m<k>`, TizaCore's
    /// withNewMisconception), as the web's addMisconception. The transaction reads the server, so first it waits for
    /// this device's writes of the ticket the server has not confirmed (a move just made), at most
    /// `pendingWritesTimeout`, as the web's localWritesReachedServer; iOS waits for the ticket's own writes, as
    /// `releaseClaim` does for its slip. `online` is the session's connection now. Offline, if those writes do not
    /// arrive in time, or if the transaction fails as `unavailable`, it throws `NeedsConnectionError` without writing.
    /// A ticket at the cap throws `NewMisconceptionError.full`, and a missing one `.noTicket`; neither writes. The block
    /// may run more than once, so it only reads and decides with TizaCore's newMisconceptionUpdate.
    func addMisconception(ticketId: String, _ m: NewMisconception, online: Bool) async throws -> String {
        let ref = document("tickets", ticketId)
        guard await docWritesReachedServer(ref, online: online, timeout: Self.pendingWritesTimeout) else {
            throw NeedsConnectionError()
        }
        let value: Any?
        do {
            value = try await Firestore.firestore().runTransaction { transaction, errorPointer -> Any? in
                let snap: DocumentSnapshot
                do {
                    snap = try transaction.getDocument(ref)
                } catch {
                    errorPointer?.pointee = error as NSError
                    return nil
                }
                do throws(NewMisconceptionError) {
                    let added = try newMisconceptionUpdate(snap.data(), m)
                    transaction.updateData(added.fields, forDocument: ref)
                    return MisconceptionOutcome.added(added.id)
                } catch {
                    return MisconceptionOutcome.refused(error)
                }
            }
        } catch {
            if isUnavailable(error) { throw NeedsConnectionError() }
            throw error
        }
        switch value as? MisconceptionOutcome {
        case .added(let id)?: return id
        case .refused(let reason)?: throw reason
        case nil: throw UnexpectedTransactionResult()
        }
    }

    // MARK: - Slips

    /// Writes a capture, the slip and its images under `slipId(ticketId, seat)`, in one batch: a new capture of the
    /// same seat replaces the previous one whole, attempts included. The batch is in the local cache when this returns,
    /// offline too; the server's answer goes to `WriteErrors`. Throws what `captureDocs` throws, before writing.
    func putCapture(_ slip: SlipDoc, _ images: SlipImagesDoc) throws {
        let docs = try captureDocs(slip: slip, images: images)
        let slipRef = document("slips", docs.id)
        let batch = Firestore.firestore().batch()
        batch.setData(docs.slip.data(), forDocument: slipRef)
        batch.setData(docs.images.data(), forDocument: document("slipImages", docs.id))
        batch.commit(completion: WriteErrors.completion(op: "putCapture", path: slipRef.path))
    }

    /// The slips of the ticket, by seat number. It calls back on metadata changes too, so a slip written on this device
    /// counts while it waits in the cache (offline), and again when the server confirms it.
    func subscribeSlips(
        ticketId: String, _ cb: @escaping @Sendable (SlipEntries) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("slips").whereField("ticketId", isEqualTo: ticketId).addSnapshotListener(includeMetadataChanges: true) {
            snap, error in
            guard let snap else { return failed("subscribeSlips", error, onError) }
            let slips: SlipEntries = snap.documents.compactMap { d in
                guard let doc = SlipDoc(data: d.data()) else {
                    log.warning("skipped slips/\(d.documentID, privacy: .public): it does not decode")
                    return nil
                }
                return (id: d.documentID, doc: doc, hasPendingWrites: d.metadata.hasPendingWrites)
            }
            cb(slips.sorted { bySeat($0.id, $0.doc.seat, $1.id, $1.doc.seat) })
        }
    }

    /// The slips of the ticket, read once, by seat, as the web's getSlips: from the server, or from the cache when it
    /// cannot be reached.
    func getSlips(ticketId: String) async throws -> Entries<SlipDoc> {
        let snap = try await collection("slips").whereField("ticketId", isEqualTo: ticketId).getDocuments()
        return entries(snap, "slips", SlipDoc.init(data:)).sorted { bySeat($0.id, $0.doc.seat, $1.id, $1.doc.seat) }
    }

    /// Every slip of the user, read once, by id, as the web's getAllSlips: only the metadata (the images are in
    /// another document). The image retention reads them.
    func getAllSlips() async throws -> Entries<SlipDoc> {
        let snap = try await collection("slips").getDocuments()
        return entries(snap, "slips", SlipDoc.init(data:)).sorted { $0.id.utf16.lexicographicallyPrecedes($1.id.utf16) }
    }

    /// The images of the slip, read once: from the server, or from the cache when it cannot be reached; nil if they do
    /// not exist or do not decode, as the web's getSlipImages. Throws if they can be read from neither.
    func getSlipImages(_ slipId: String) async throws -> SlipImagesDoc? {
        decoded(try await document("slipImages", slipId).getDocument(), "slipImages", SlipImagesDoc.init(data:))
    }

    /// The images of the slip; nil if they do not exist or do not decode. Listening keeps them in the offline cache.
    func subscribeSlipImages(
        _ slipId: String, _ cb: @escaping @Sendable (SlipImagesDoc?) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        document("slipImages", slipId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeSlipImages", error, onError) }
            cb(decoded(snap, "slipImages", SlipImagesDoc.init(data:)))
        }
    }

    // MARK: - Readings

    /// A batch that does not hold up as `parseReadingBatch` reads it: it is not written.
    struct InvalidReadingBatch: Error {}

    /// Adds a batch of readings under an automatic id; it never overwrites another. Throws, before writing, if the
    /// batch does not hold up whole as `parseReadingBatch` reads it, as the web's appendReadings.
    func appendReadings(_ batch: ReadingBatchDoc) throws {
        guard let parsed = parseReadingBatch(batch.data()), parsed.dropped == 0 else { throw InvalidReadingBatch() }
        let ref = collection("readings").document()
        ref.setData(parsed.batch.data(), completion: WriteErrors.completion(op: "appendReadings", path: ref.path))
    }

    /// The reading batches of the ticket, of every capture, as the web's subscribeReadings: each read by
    /// `parseReadingBatch` (what it drops is logged), ordered by their earliest reading, then by id.
    func subscribeReadings(
        ticketId: String, _ cb: @escaping @Sendable ([ReadingBatchDoc]) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("readings").whereField("ticketId", isEqualTo: ticketId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeReadings", error, onError) }
            cb(readingBatches(snap))
        }
    }

    /// The reading batches of the ticket, read once, in subscribeReadings' order, as the web's getReadings.
    func getReadings(ticketId: String) async throws -> [ReadingBatchDoc] {
        readingBatches(try await collection("readings").whereField("ticketId", isEqualTo: ticketId).getDocuments())
    }

    // MARK: - Suggestions and plans

    /// The suggestions of the ticket, as the web's subscribeSuggestions: by question, then by answer and by id in code
    /// units.
    func subscribeSuggestions(
        ticketId: String, _ cb: @escaping @Sendable (Entries<SuggestionDoc>) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("suggestions").whereField("ticketId", isEqualTo: ticketId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeSuggestions", error, onError) }
            cb(suggestions(snap))
        }
    }

    /// The suggestions of the ticket, read once, in subscribeSuggestions' order.
    func getSuggestions(ticketId: String) async throws -> Entries<SuggestionDoc> {
        suggestions(try await collection("suggestions").whereField("ticketId", isEqualTo: ticketId).getDocuments())
    }

    /// Confirms or rejects a suggestion, as the web's setSuggestionStatus: only `status`, and `misconceptionId` when
    /// one is given. iOS never classifies answers (plan D14); a confirmed new error is added to the ticket first, by
    /// `addMisconception` (ruling R14a).
    func setSuggestionStatus(_ id: String, _ status: SuggestionStatus, misconceptionId: String? = nil) {
        let ref = document("suggestions", id)
        ref.updateData(
            SuggestionDoc.statusUpdate(status, misconceptionId: misconceptionId),
            completion: WriteErrors.completion(op: "setSuggestionStatus", path: ref.path))
    }

    /// The ticket's reteach plan; nil if there is none or it does not decode. iOS shows a plan, it never writes one.
    func subscribePlan(
        ticketId: String, _ cb: @escaping @Sendable (PlanDoc?) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        document("plans", ticketId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribePlan", error, onError) }
            cb(decoded(snap, "plans", PlanDoc.init(data:)))
        }
    }

    // MARK: - Notes

    /// Writes the note, already sealed, under `notes/{ticketId}-{seat}`, replacing the one there, as the web's
    /// saveNote. It works offline.
    func saveNote(_ note: NoteDoc) {
        let ref = document("notes", slipId(ticketId: note.ticketId, seat: note.seat))
        ref.setData(note.data(), completion: WriteErrors.completion(op: "saveNote", path: ref.path))
    }

    /// The notes of the ticket, by seat, as the web's subscribeNotes.
    func subscribeNotes(
        ticketId: String, _ cb: @escaping @Sendable (Entries<NoteDoc>) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("notes").whereField("ticketId", isEqualTo: ticketId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeNotes", error, onError) }
            cb(entries(snap, "notes", NoteDoc.init(data:)).sorted { bySeat($0.id, $0.doc.seat, $1.id, $1.doc.seat) })
        }
    }

    // MARK: - Image retention

    /// Sets the date from which the slip's images may be deleted to `when`, only if they are of the capture
    /// `captureId` and have no date yet (TizaCore's scheduleDecision), as the web's scheduleImagesDeletion: a date
    /// another device set is never moved. The transaction reads the server, so first it waits for this device's
    /// pending writes of the document (a capture just saved), at most `pendingWritesTimeout`. Offline, if those writes
    /// do not arrive in time, or if the transaction fails as `unavailable`, it answers `notNow` without writing. The
    /// transaction downloads the whole document (up to 1 MiB): the caller remembers what is settled.
    func scheduleImagesDeletion(slipId: String, captureId: String, when: Double, online: Bool) async throws
        -> ScheduleResult
    {
        let ref = document("slipImages", slipId)
        guard await docWritesReachedServer(ref, online: online, timeout: Self.pendingWritesTimeout) else { return .notNow }
        do {
            let value = try await Firestore.firestore().runTransaction { transaction, errorPointer -> Any? in
                let snap: DocumentSnapshot
                do {
                    snap = try transaction.getDocument(ref)
                } catch {
                    errorPointer?.pointee = error as NSError
                    return nil
                }
                let result = scheduleDecision(snap.data(), captureId: captureId)
                if result == .scheduled { transaction.updateData(SlipImagesDoc.deleteAfterUpdate(when), forDocument: ref) }
                return result
            }
            guard let result = value as? ScheduleResult else { throw UnexpectedTransactionResult() }
            return result
        } catch {
            if isUnavailable(error) { return .notNow }
            throw error
        }
    }

    /// Deletes the images whose date has come (`deleteAfter` ≤ `now`) and returns how many it deleted, as the web's
    /// deleteExpiredImages. It skips those with writes of this device the server does not have yet (a new capture),
    /// and each deletion reads the date again in a transaction (TizaCore's imagesExpired), in case a new capture
    /// replaced the document. A deletion that fails is logged and the rest go on. Offline it deletes nothing.
    func deleteExpiredImages(now: Double, online: Bool) async throws -> Int {
        guard online else { return 0 }
        let expired = try await collection("slipImages").whereField("deleteAfter", isLessThanOrEqualTo: now)
            .getDocuments()
        var deleted = 0
        for d in expired.documents {
            let ref = d.reference
            if let cached = try? await ref.getDocument(source: .cache), cached.metadata.hasPendingWrites { continue }
            do {
                let value = try await Firestore.firestore().runTransaction { transaction, errorPointer -> Any? in
                    let snap: DocumentSnapshot
                    do {
                        snap = try transaction.getDocument(ref)
                    } catch {
                        errorPointer?.pointee = error as NSError
                        return nil
                    }
                    guard imagesExpired(snap.data(), now: now) else { return false }
                    transaction.deleteDocument(ref)
                    return true
                }
                if value as? Bool == true { deleted += 1 }
            } catch {
                let ns = error as NSError
                log.error(
                    "deleteExpiredImages: slipImages/\(d.documentID, privacy: .public) was not deleted (\(ns.domain, privacy: .public) \(ns.code))"
                )
            }
        }
        return deleted
    }

    // MARK: - The reading queue

    /// What a claim transaction did: its result and, when `claimed`, the claim it wrote, which a release of this same
    /// claim names (TizaCore's releasesClaim).
    struct LeaseOutcome: Sendable {
        let result: ClaimResult
        let claim: SlipClaim?
        /// The cache was ahead of the server: this device's capture had not reached it (TizaCore's cacheAheadOfServer).
        var cacheAhead = false

        static let offline = LeaseOutcome(result: .offline, claim: nil)
    }

    /// Takes or extends this device's claim on the slip for `leaseMs`, in a transaction, as the web's lease (claimSlip
    /// and renewClaim). `online` is the session's connection now: without it, `offline` at once. A transaction that
    /// fails as `unavailable` is `offline` too. The engine takes an `offline` claim it asked for online as a failure
    /// that looks like the network (plan D6), whatever its cause here: it probes the connection, and claims again only
    /// if the probe gets there.
    ///
    /// A transaction reads the server, ahead of this device's own write queue. Right after a capture on this iPhone
    /// the server still has the slip's old capture (or none) while the cache shows the new one: the web's lease
    /// answers `offline` then, and the engine reads without a claim, so another device claims and reads the same
    /// capture once its batch lands (seen live in task 13, step 5). Here the lease waits instead for the slip's own
    /// writes to reach the server, for what the engine's claim deadline leaves (TizaCore's ownCaptureWaitMs, counted
    /// from `now`, when the claim was asked for), and runs the transaction once more; only if they do not arrive does
    /// it answer `offline`, and the engine then probes and skips the slip. A cancelled task (the store's
    /// engine stopped) ends the wait and answers `offline`.
    func lease(slipId: String, captureId: String, deviceId: String, now: Double, online: Bool) async throws
        -> LeaseOutcome
    {
        guard online, !Task.isCancelled else { return .offline }
        let ref = document("slips", slipId)
        let first = try await leaseOnce(ref, captureId: captureId, deviceId: deviceId, now: now)
        guard first.cacheAhead else { return first }
        let waitMs = ownCaptureWaitMs(claimRequestedAt: now, now: epochMilliseconds())
        guard waitMs > 0, await docWritesReachedServer(ref, online: online, timeout: .milliseconds(waitMs)),
            !Task.isCancelled
        else { return .offline }
        let second = try await leaseOnce(ref, captureId: captureId, deviceId: deviceId, now: now)
        return second.cacheAhead ? .offline : second
    }

    /// One claim transaction, after a look at the cache (TizaCore's leaseDecision).
    private func leaseOnce(_ ref: DocumentReference, captureId: String, deviceId: String, now: Double) async throws
        -> LeaseOutcome
    {
        let cached = try? await ref.getDocument(source: .cache)
        let cachedCaptureId = cached?.data()?["captureId"] as? String
        let cachedPendingWrites = cached?.metadata.hasPendingWrites ?? false
        do {
            let value = try await Firestore.firestore().runTransaction { transaction, errorPointer -> Any? in
                let snap: DocumentSnapshot
                do {
                    snap = try transaction.getDocument(ref)
                } catch {
                    errorPointer?.pointee = error as NSError
                    return nil
                }
                let decision = leaseDecision(
                    cachedCaptureId: cachedCaptureId, cachedPendingWrites: cachedPendingWrites,
                    server: snap.data().flatMap(SlipDoc.init(data:)), captureId: captureId, deviceId: deviceId, now: now)
                if let claim = decision.claim { transaction.updateData(SlipDoc.claimUpdate(claim), forDocument: ref) }
                // leaseDecision's only `offline` is the cache ahead of the server.
                return LeaseOutcome(
                    result: decision.result, claim: decision.claim, cacheAhead: decision.result == .offline)
            }
            guard let outcome = value as? LeaseOutcome else { throw UnexpectedTransactionResult() }
            return outcome
        } catch {
            if isUnavailable(error) { return .offline }
            throw error
        }
    }

    /// Releases the claim `mine` (the one the caller's lease wrote), as the web's releaseClaim, but only if the server
    /// still has that very claim: a newer one of this same device, from another engine, stays (TizaCore's
    /// releasesClaim). The transaction reads the server, so first it waits for the writes of this slip the server has
    /// not confirmed (the saveAttempts the engine has just written), at most `pendingWritesTimeout`: otherwise the
    /// commit would fail and be retried. Offline, or if those writes do not arrive in time, it does nothing and the
    /// claim ends at its term. `unavailable` is not an error.
    func releaseClaim(slipId: String, mine: SlipClaim, online: Bool) async throws {
        let ref = document("slips", slipId)
        guard await docWritesReachedServer(ref, online: online, timeout: Self.pendingWritesTimeout) else { return }
        do {
            _ = try await Firestore.firestore().runTransaction { transaction, errorPointer -> Any? in
                do {
                    let snap = try transaction.getDocument(ref)
                    if releasesClaim(snap.data().flatMap(SlipDoc.init(data:)), mine: mine) {
                        transaction.updateData(SlipDoc.claimUpdate(nil), forDocument: ref)
                    }
                } catch {
                    errorPointer?.pointee = error as NSError
                }
                return nil
            }
        } catch {
            if !isUnavailable(error) { throw error }
        }
    }

    /// Saves the capture's attempt log and the boxes the engine found exhausted, as the web's saveAttempts (4bb919e):
    /// with this capture's attempts, or none, in the cached slip, per key (only `touched`, the keys this reading noted),
    /// so a key another reader of the capture noted stays; otherwise the whole field (TizaCore's attemptsSave). Each
    /// key goes as a FieldPath's components, since keys carry `:` and `#`. A reader drops a log of another capture.
    /// It works offline: the cache is read, never the server.
    func saveAttempts(
        slipId: String, captureId: String, log: AttemptLog, exhaustedBoxes: [Int], touched: [String]
    ) async {
        let ref = document("slips", slipId)
        let cached = try? await ref.getDocument(source: .cache)
        let updates = SlipDoc.attemptsSave(
            cached: cached?.exists == true ? cached?.data() : nil,
            SlipAttempts(captureId: captureId, log: log, exhaustedBoxes: exhaustedBoxes), touched: touched)
        var fields: [AnyHashable: Any] = [:]
        for update in updates { fields[FieldPath(update.path)] = update.value }
        update(ref, fields, op: "saveAttempts")
    }

    /// Updates the document without waiting for the server (its answer goes to `WriteErrors`): a synchronous call, so
    /// an async caller does not wait for the acknowledgement.
    private func update(_ ref: DocumentReference, _ fields: [AnyHashable: Any], op: String) {
        ref.updateData(fields, completion: WriteErrors.completion(op: op, path: ref.path))
    }

    /// Saves on the slip the mark of a "Read now in the cloud" (TizaCore's Rearm.swift); it replaces the previous one.
    /// It works offline. A new capture removes it with the rest of the slip.
    func rearmCloudReads(slipId: String, rearm: CloudRearm) {
        let ref = document("slips", slipId)
        ref.updateData(
            SlipDoc.cloudRearmUpdate(rearm), completion: WriteErrors.completion(op: "rearmCloudReads", path: ref.path))
    }

    /// How long a release waits for the pending writes of its slip, as the web's PENDING_WRITES_TIMEOUT_MS.
    static let pendingWritesTimeout: Duration = .seconds(30)

    /// A transaction's block returned something it never returns.
    struct UnexpectedTransactionResult: Error {}

    /// As the web's docWritesReachedServer: whether the writes of this device on `ref` that the server has not
    /// confirmed reached it. True at once if the cache shows none (or does not have the document); otherwise it listens
    /// to the document with its metadata until a snapshot without pending writes, which comes when the server confirms
    /// them, at most `timeout`. False offline, if the listener fails, the time runs out or the task is cancelled; the
    /// listener is always removed.
    private func docWritesReachedServer(_ ref: DocumentReference, online: Bool, timeout: Duration) async -> Bool {
        guard online else { return false }
        guard let cached = try? await ref.getDocument(source: .cache), cached.metadata.hasPendingWrites else {
            return true
        }
        let wait = PendingWritesWait()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                wait.start(ref, timeout: timeout, continuation: continuation)
            }
        } onCancel: {
            wait.finish(false)
        }
    }

    // MARK: - Settings and devices

    /// The settings; nil if the teacher has not saved any yet. A field may be missing: the web saves only what changes.
    /// `fromCache`: the snapshot comes from the local cache, not the server, so a nil from it does not say the server
    /// has no settings (starting offline, the cache may lack them). It listens to metadata changes too, as the web's
    /// subscribeSettings: so the server's snapshot that only confirms what the cache showed arrives (Firestore does not
    /// call back for it otherwise).
    func subscribeSettings(
        _ cb: @escaping @Sendable (_ settings: SettingsDoc?, _ fromCache: Bool) -> Void,
        onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        settingsDocument.addSnapshotListener(includeMetadataChanges: true) { snap, error in
            guard let snap else { return failed("subscribeSettings", error, onError) }
            cb(snap.data().map(SettingsDoc.init(data:)), snap.metadata.isFromCache)
        }
    }

    /// Saves only the image preference, with merge: the other fields stay as they are on the server, even the ones
    /// this device has not read yet.
    func saveImagePreference(_ p: ImagePreference) {
        let ref = settingsDocument
        ref.setData(
            SettingsDoc(imagePreference: p).data(), merge: true,
            completion: WriteErrors.completion(op: "saveImagePreference", path: ref.path))
    }

    /// Writes `devices/{id}` whole, as the web's `upsertDevice`.
    func upsertDevice(_ id: String, _ d: DeviceDoc) {
        let ref = document("devices", id)
        ref.setData(d.data(), completion: WriteErrors.completion(op: "upsertDevice", path: ref.path))
    }

    /// The teacher's devices, the most recently active first.
    func subscribeDevices(
        _ cb: @escaping @Sendable (Entries<DeviceDoc>) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        collection("devices").addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeDevices", error, onError) }
            cb(entries(snap, "devices", DeviceDoc.init(data:)).sorted { newestFirst($0.id, $0.doc.lastActiveAt, $1.id, $1.doc.lastActiveAt) })
        }
    }

    // MARK: - Helpers

    private var settingsDocument: DocumentReference { document("meta", "settings") }

    private func collection(_ name: String) -> CollectionReference {
        Firestore.firestore().collection("users").document(uid).collection(name)
    }

    private func document(_ collectionName: String, _ id: String) -> DocumentReference {
        collection(collectionName).document(id)
    }
}

/// The documents of a query that decode, with their ids; the others are logged and left out.
private func entries<D>(_ snap: QuerySnapshot, _ name: String, _ decode: ([String: Any]) -> D?) -> FirestoreRepo.Entries<D> {
    snap.documents.compactMap { d in
        guard let doc = decode(d.data()) else {
            log.warning("skipped \(name, privacy: .public)/\(d.documentID, privacy: .public): it does not decode")
            return nil
        }
        return (id: d.documentID, doc: doc)
    }
}

/// A document read once: nil if it does not exist; `UndecodableDocument` if it exists and does not decode.
private func once<D>(_ snap: DocumentSnapshot, _ decode: ([String: Any]) -> D?) throws -> D? {
    guard let data = snap.data() else { return nil }
    guard let doc = decode(data) else {
        log.warning("\(snap.reference.path, privacy: .private) does not decode")
        throw FirestoreRepo.UndecodableDocument(path: snap.reference.path)
    }
    return doc
}

/// The document if it exists and decodes; one that does not decode is logged.
private func decoded<D>(_ snap: DocumentSnapshot, _ name: String, _ decode: ([String: Any]) -> D?) -> D? {
    guard let data = snap.data() else { return nil }
    guard let doc = decode(data) else {
        log.warning("skipped \(name, privacy: .public)/\(snap.documentID, privacy: .public): it does not decode")
        return nil
    }
    return doc
}

/// The web's order: the larger time first, then by id in UTF-16 code units (JavaScript's `<`).
private func newestFirst(_ aId: String, _ aTime: Double, _ bId: String, _ bTime: Double) -> Bool {
    aTime != bTime ? aTime > bTime : aId.utf16.lexicographicallyPrecedes(bId.utf16)
}

/// The web's bySeat: by seat, then by id in code units.
private func bySeat(_ aId: String, _ aSeat: Int, _ bId: String, _ bSeat: Int) -> Bool {
    aSeat != bSeat ? aSeat < bSeat : aId.utf16.lexicographicallyPrecedes(bId.utf16)
}

/// The suggestions of a query, as the web orders them: by question, then by answer and by id in code units.
private func suggestions(_ snap: QuerySnapshot) -> FirestoreRepo.Entries<SuggestionDoc> {
    entries(snap, "suggestions", SuggestionDoc.init(data:)).sorted { a, b in
        if a.doc.question != b.doc.question { return a.doc.question < b.doc.question }
        if !a.doc.answer.utf16.elementsEqual(b.doc.answer.utf16) {
            return a.doc.answer.utf16.lexicographicallyPrecedes(b.doc.answer.utf16)
        }
        return a.id.utf16.lexicographicallyPrecedes(b.id.utf16)
    }
}

private func failed(_ what: String, _ error: (any Error)?, _ onError: (@Sendable () -> Void)?) {
    let ns = error.map { $0 as NSError }
    log.error(
        "\(what, privacy: .public) failed (\(ns?.domain ?? "no error", privacy: .public) \(ns?.code ?? 0)): \(ns?.localizedDescription ?? "", privacy: .private)"
    )
    onError?()
}

/// The batches of a readings query, as the web's readingBatches: each read by `parseReadingBatch`, ordered by their
/// earliest reading (a batch without readings last), then by id in code units. What it drops is logged, counted.
private func readingBatches(_ snap: QuerySnapshot) -> [ReadingBatchDoc] {
    var dropped = 0
    var kept: [(id: String, batch: ReadingBatchDoc, at: Double)] = []
    for d in snap.documents {
        guard let parsed = parseReadingBatch(d.data()) else {
            dropped += 1
            continue
        }
        dropped += parsed.dropped
        kept.append((d.documentID, parsed.batch, parsed.batch.readings.map(\.reading.at).min() ?? .infinity))
    }
    if dropped > 0 { log.warning("subscribeReadings: dropped \(dropped) readings that do not hold up") }
    kept.sort { $0.at != $1.at ? $0.at < $1.at : $0.id.utf16.lexicographicallyPrecedes($1.id.utf16) }
    return kept.map(\.batch)
}

/// Firestore's `unavailable`: the server could not be reached.
private func isUnavailable(_ error: any Error) -> Bool {
    let ns = error as NSError
    return ns.domain == FirestoreErrorDomain && ns.code == FirestoreErrorCode.unavailable.rawValue
}

/// One wait of docWritesReachedServer: the first of the listener, the deadline and a cancellation ends it, once, and
/// removes the listener and cancels the deadline. Both hold it until then. A cancellation that comes before `start`
/// makes `start` answer false at once.
private final class PendingWritesWait: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Bool, Never>?
    private var registration: (any ListenerRegistration)?
    private var timer: Task<Void, Never>?
    private var done = false

    func start(_ ref: DocumentReference, timeout: Duration, continuation: CheckedContinuation<Bool, Never>) {
        let endedAlready: Bool = lock.withLock {
            if done { return true }
            self.continuation = continuation
            return false
        }
        if endedAlready { return continuation.resume(returning: false) }
        let timer = Task {
            do {
                try await Task.sleep(for: timeout)
            } catch {
                return  // cancelled: the listener answered first
            }
            self.finish(false)
        }
        let registration = ref.addSnapshotListener(includeMetadataChanges: true) { snap, error in
            guard let snap, error == nil else { return self.finish(false) }
            if !snap.metadata.hasPendingWrites { self.finish(true) }
        }
        // If it ended before the listener was registered, the listener goes now.
        let ended: Bool = lock.withLock {
            self.timer = timer
            self.registration = registration
            return done
        }
        if ended {
            registration.remove()
            timer.cancel()
        }
    }

    func finish(_ reached: Bool) {
        let taken: (CheckedContinuation<Bool, Never>?, (any ListenerRegistration)?, Task<Void, Never>?)? = lock.withLock {
            guard !done else { return nil }
            done = true
            let taken = (continuation, registration, timer)
            continuation = nil
            registration = nil
            timer = nil
            return taken
        }
        guard let (continuation, registration, timer) = taken else { return }
        registration?.remove()
        timer?.cancel()
        continuation?.resume(returning: reached)
    }
}
