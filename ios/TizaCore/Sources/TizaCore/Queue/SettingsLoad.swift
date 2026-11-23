// When the saved settings of a user count as loaded, as `settingsLoaded` in web/src/app/session.tsx (web 570cd7d and
// 253dd91). The engine host does not read in the cloud while they are not (engineHostStep), and the router assumes
// "Only my devices" meanwhile (iosRouting with nil).

/// What the settings listener of one user has said, as the web's `saved`: the last document (nil: there is none),
/// whether some snapshot came from the server and not from the local cache (`synced`), and whether the listener failed
/// (Firestore does not call it again). The session keeps one per user and starts again with `initial` on a change of
/// account, so what one account's listener said never counts for another.
public struct SettingsListenState: Equatable, Sendable {
    public var doc: SettingsDoc?
    public var synced: Bool
    public var failed: Bool

    public init(doc: SettingsDoc?, synced: Bool, failed: Bool) {
        self.doc = doc
        self.synced = synced
        self.failed = failed
    }

    /// Before the listener's first answer.
    public static let initial = SettingsListenState(doc: nil, synced: false, failed: false)

    /// A snapshot of the settings document: `doc` nil if it does not exist, `fromCache` from its metadata. What the
    /// server said once keeps counting when the cache repeats it later (the connection went).
    public func arrived(_ doc: SettingsDoc?, fromCache: Bool) -> SettingsListenState {
        SettingsListenState(doc: doc, synced: synced || !fromCache, failed: false)
    }

    /// The listener failed: the document and `synced` stay as they were.
    public func failing() -> SettingsListenState {
        SettingsListenState(doc: doc, synced: synced, failed: true)
    }

    /// The settings are this user's saved ones: the listener has not failed, and a snapshot came from the server or
    /// the document carries the image preference. A cache's "no settings" is not enough: starting offline, the cache
    /// may lack what the teacher saved on another device; nor is a cached document without the preference, such as an
    /// offline write of another field.
    public var loaded: Bool {
        !failed && (synced || doc?.imagePreference != nil)
    }

    /// The image preference with the web's default filled in: "Automatic" when none was saved.
    public var preference: ImagePreference {
        doc?.imagePreference ?? .auto
    }
}
