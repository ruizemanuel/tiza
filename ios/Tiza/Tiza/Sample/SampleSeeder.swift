import Foundation
import TizaCore
import os

private let log = Logger(subsystem: "app.tiza", category: "sample")

/// The sample class of plan D10, as the web's `ensureDemoSeeded` (web/src/demo/seedDemo.ts) seeds its demo: the class
/// `sample` with the fictional students of the web's demo, its key in this iPhone's keychain, and the approved ticket
/// `DEM00001`, both marked `demo: true`. The class and the ticket come from shared/vectors/demo.json and the photos
/// from web/public/demo/photos: the Xcode project references both from where they are, so the bundle carries them
/// without a copy in ios/.
enum SampleSeeder {
    enum SeedError: Error {
        /// The bundle lacks demo.json: the build did not carry it.
        case missingResource
    }

    /// The sample class of the bundle's demo.json; nil (and logged) if the build did not carry it.
    static let sample: SampleClass? = {
        do {
            return try load()
        } catch {
            log.error("demo.json did not load: \(String(describing: error), privacy: .public)")
            return nil
        }
    }()

    /// Whether the ticket is the sample class's, the one its sample photos are of.
    static func isSampleTicket(_ ticketId: String, classId: String) -> Bool {
        guard let sample else { return false }
        return classId == sample.classId && ticketId == sample.ticketId
    }

    /// The sample photos in seat order (the number after the last `-` of the name): iphone16-1.jpg … iphone16-12.jpg,
    /// with motog32-4.jpg and motog32-7.jpg. Empty, and logged, if the build did not carry the folder.
    static func photoURLs() -> [URL] {
        guard let folder = Bundle.main.url(forResource: "photos", withExtension: nil),
            let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        else {
            log.error("the bundle has no sample photos")
            return []
        }
        func seat(_ url: URL) -> Int {
            Int(url.deletingPathExtension().lastPathComponent.split(separator: "-").last ?? "") ?? .max
        }
        return files.filter { $0.pathExtension.lowercased() == "jpg" }
            .sorted { (seat($0), $0.lastPathComponent) < (seat($1), $1.lastPathComponent) }
    }

    /// Leaves the sample class seeded in `repo`'s account. Idempotent, as the web's:
    /// - without the class: a new key, saved in the keychain before the class is created (if it cannot be saved,
    ///   nothing is created and this throws), and the class with its roster sealed;
    /// - with the class but without a key on this iPhone that opens its roster: a new key, saved first, and the roster
    ///   sealed again (the names are fictional, so nothing is lost);
    /// - the ticket `DEM00001` only if it does not exist; if it does, it is left as it is, with its slips.
    /// The reads come from the server, or from the cache offline; a read that fails, or a document that exists and does
    /// not decode, throws before writing anything over it.
    static func seed(repo: FirestoreRepo, keys: ClassKeyStore = ClassKeyStore()) async throws {
        let sample = try load()
        let now = epochMilliseconds()
        let classId = sample.classId
        if let existing = try await repo.getClass(classId) {
            if !opens(keys.load(classId), classId: classId, existing) {
                let key = generateClassKey()
                try keys.save(classId, key)
                repo.updateClassRoster(
                    classId, try sealRoster(key: key, classId: classId, roster: Roster(names: sample.names)))
            }
        } else {
            let key = generateClassKey()
            try keys.save(classId, key)
            repo.createClass(classId, try sample.classDoc(key: key, now: now))
        }
        if try await repo.getTicket(sample.ticketId) == nil {
            repo.saveTicket(sample.ticketId, sample.ticketDoc(now: now))
        }
    }

    private static func load() throws -> SampleClass {
        guard let url = Bundle.main.url(forResource: "demo", withExtension: "json") else {
            throw SeedError.missingResource
        }
        return try SampleClass.load(from: Data(contentsOf: url))
    }

    /// Whether `key` opens the class's roster; false without a key or without a roster, as the web's `opens`.
    private static func opens(_ key: Data?, classId: String, _ c: ClassDoc) -> Bool {
        guard let key, let roster = c.roster else { return false }
        return (try? openRoster(key: key, classId: classId, envelope: roster)) != nil
    }
}
