import Foundation
import Observation
import TizaCore

/// The rosters of the teacher's classes, opened on this iPhone with the keys in its keychain, as `useRoster` of
/// web/src/app/classes/roster.ts. The names exist only in memory: never in a log, on disk or in Firebase.
///
/// - The classes come from Home's listener (`update`), the only one the app keeps on the class list: this service
///   holds the same snapshot by id, for the class screen and for checking a link code against the whole account.
/// - A class's roster is opened again when its bytes change (the web can edit the names) and when a key is saved for
///   it here (`adopt`); a new snapshot with the same bytes does not read the keychain again.
/// - A class counts as linked only when this iPhone has its key and the key opens the roster, or the class has no
///   roster to open (an old or a demo class).
/// - Everything is dropped when the user changes or signs out (`reset`); the keys stay in the keychain.
@MainActor @Observable final class RosterService {
    enum Status: Equatable {
        /// This iPhone has no key for the class.
        case noKey
        /// The key on this iPhone does not open the roster: linking again replaces it.
        case badKey
        /// The key opens the roster, or the class has no roster.
        case linked
    }

    /// The classes of the signed-in user, by id, from the last snapshot of Home's listener.
    private(set) var classes: [String: ClassDoc] = [:]
    private var opened: [String: Opened] = [:]

    @ObservationIgnored private let store = ClassKeyStore()
    @ObservationIgnored private var uid: String?

    /// A roster as opened from these bytes: any other bytes open it again.
    private struct Opened {
        let envelope: Data?
        let status: Status
        let names: [Int: String]
    }

    /// Drops the classes and names of the previous user; `update` then takes only `uid`'s classes.
    func reset(uid: String?) {
        self.uid = uid
        classes = [:]
        opened = [:]
    }

    /// The new snapshot of `uid`'s classes: rosters that are new or changed are opened, removed classes dropped.
    func update(_ entries: FirestoreRepo.Entries<ClassDoc>, uid: String) {
        guard uid == self.uid else { return }
        let next = Dictionary(entries.map { ($0.id, $0.doc) }, uniquingKeysWith: { first, _ in first })
        if next != classes { classes = next }
        for (classId, doc) in next where opened[classId].map({ $0.envelope != doc.roster }) ?? true {
            opened[classId] = open(classId, doc)
        }
        if opened.keys.contains(where: { next[$0] == nil }) {
            opened = opened.filter { next[$0.key] != nil }
        }
    }

    /// Saves `key` as the key of `classId` on this iPhone, replacing any other, and opens the roster with it. The
    /// caller has checked that it opens the roster (`checkLink`, `checkRecoveryCode`).
    func adopt(_ key: Data, classId: String) throws {
        try store.save(classId, key)
        if let doc = classes[classId] { opened[classId] = open(classId, doc) }
    }

    func status(of classId: String) -> Status {
        opened[classId]?.status ?? .noKey
    }

    /// The names by seat number, or nil without a roster opened on this iPhone or without names in it.
    func names(for classId: String) -> [Int: String]? {
        guard let names = opened[classId]?.names, !names.isEmpty else { return nil }
        return names
    }

    /// "No. 17 · Ava M." / "N.º 17 · Ava M."; without a name or without the roster, only "No. 17" / "N.º 17".
    func displayName(classId: String, seat: Int) -> String {
        let label = tr("roster.seat", seat)
        guard let name = names(for: classId)?[seat], !name.isEmpty else { return label }
        return "\(label) · \(name)"
    }

    private func open(_ classId: String, _ doc: ClassDoc) -> Opened {
        guard let key = store.load(classId) else { return Opened(envelope: doc.roster, status: .noKey, names: [:]) }
        guard let envelope = doc.roster else {
            let status: Status = keyOpensRoster(key, classId: classId, classDoc: doc) ? .linked : .badKey
            return Opened(envelope: nil, status: status, names: [:])
        }
        // A roster that does not open is not logged: the error says nothing useful and the bytes are the class's.
        guard let roster = try? openRoster(key: key, classId: classId, envelope: envelope) else {
            return Opened(envelope: envelope, status: .badKey, names: [:])
        }
        return Opened(envelope: envelope, status: .linked, names: roster.names)
    }
}
