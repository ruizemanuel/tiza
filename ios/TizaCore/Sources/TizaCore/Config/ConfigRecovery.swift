// How the app keeps Remote Config's real-time listener alive (live walk-through W2). firebase-ios-sdk 12.19.3
// (FirebaseRemoteConfig/Sources/RCNConfigRealtime.m): after a failed stream it retries with an exponential back-off
// (2 min at first, doubled up to 4 h, ±50 %; RCNConfigSettings.m) while retries remain (7, reset only by an answer of
// the server); once they are spent, `retryHTTPConnection` reports `RemoteConfigUpdateError.streamError` (8001, "Unable
// to connect to the server") to the listeners and schedules nothing more. The listeners stay registered, but a stream
// opens again only when the app enters the foreground (`isInForeground`) or a listener is added, and only once the
// back-off has ended (before that, `beginRealtimeStream` reports 8001 again at once). A connection that comes back
// reopens nothing, so a teacher offline in class would not see a project switch until the app starts again.

/// What the config service does at a resume: the connection came back, or the app returned from the background.
public struct ConfigResume: Equatable, Sendable {
    /// Download and activate the values: a change published while the listener was not listening arrives now.
    public var fetch: Bool
    /// Remove the real-time listener and add it again, which asks the SDK for a new stream.
    public var resubscribe: Bool
    /// Fetch without the minimum interval between downloads: the listener failed, so the activated values may be old.
    public var ignoreFetchInterval: Bool

    public init(fetch: Bool, resubscribe: Bool, ignoreFetchInterval: Bool) {
        self.fetch = fetch
        self.resubscribe = resubscribe
        self.ignoreFetchInterval = ignoreFetchInterval
    }

    public static let nothing = ConfigResume(fetch: false, resubscribe: false, ignoreFetchInterval: false)
}

/// How long the app waits, online, after the listener failed before it adds the listener again by itself: past the
/// SDK's first back-off (3 min at most). While the SDK's back-off lasts, adding it only gets the same error back,
/// without a request, and the app waits this long again.
public let realtimeConfigRetryMs = 300_000.0

/// Whether the real-time listener has failed since it was last given a chance, and what to do about it.
///
/// - `listenerFailed(online:)`: the listener reported an error. It is never added again at once: the SDK would answer
///   with the same error while its back-off lasts, a loop. Online, it is added again after `realtimeConfigRetryMs`
///   (`retryDue`); offline, the connection's return does it.
/// - `resume(online:foreground:)`: offline nothing is tried (the connection's return is another resume). Online the
///   values are fetched, ignoring the minimum interval if the listener had failed. When the connection came back the
///   failed listener is also added again; back from the background it is not, since the SDK opens a stream itself
///   then, and a second one at the same time would race it.
public struct RealtimeConfigState: Equatable, Sendable {
    public private(set) var failed = false

    public init() {}

    /// The listener reported an error, with the connection now: in how many ms to add it again (nil: offline, when the
    /// connection comes back).
    public mutating func listenerFailed(online: Bool) -> Double? {
        failed = true
        return online ? realtimeConfigRetryMs : nil
    }

    /// The wait of `listenerFailed` ended: whether to add the listener again now.
    public mutating func retryDue(online: Bool) -> Bool {
        guard failed && online else { return false }
        failed = false
        return true
    }

    public mutating func resume(online: Bool, foreground: Bool) -> ConfigResume {
        guard online else { return .nothing }
        let wasFailed = failed
        failed = false
        return ConfigResume(fetch: true, resubscribe: wasFailed && !foreground, ignoreFetchInterval: wasFailed)
    }
}
