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

    /// The ticket; nil if it does not exist or does not decode.
    func subscribeTicket(
        _ ticketId: String, _ cb: @escaping @Sendable (TicketDoc?) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        document("tickets", ticketId).addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeTicket", error, onError) }
            cb(decoded(snap, "tickets", TicketDoc.init(data:)))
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
            // The web's bySeat: by seat, then by id.
            cb(slips.sorted { $0.doc.seat != $1.doc.seat ? $0.doc.seat < $1.doc.seat : $0.id.utf16.lexicographicallyPrecedes($1.id.utf16) })
        }
    }

    // MARK: - Settings and devices

    /// The settings; nil if the teacher has not saved any yet. A field may be missing: the web saves only what changes.
    func subscribeSettings(
        _ cb: @escaping @Sendable (SettingsDoc?) -> Void, onError: (@Sendable () -> Void)? = nil
    ) -> ListenerRegistration {
        settingsDocument.addSnapshotListener { snap, error in
            guard let snap else { return failed("subscribeSettings", error, onError) }
            cb(snap.data().map(SettingsDoc.init(data:)))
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

private func failed(_ what: String, _ error: (any Error)?, _ onError: (@Sendable () -> Void)?) {
    let ns = error.map { $0 as NSError }
    log.error(
        "\(what, privacy: .public) failed (\(ns?.domain ?? "no error", privacy: .public) \(ns?.code ?? 0)): \(ns?.localizedDescription ?? "", privacy: .private)"
    )
    onError?()
}
