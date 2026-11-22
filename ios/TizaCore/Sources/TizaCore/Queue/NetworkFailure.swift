import Foundation

// What iOS takes for a failure of the network rather than of the model (plan D6), and the probe's waits of
// web/src/data/connectivity.ts. A call that fails this way makes the session probe the origin: if the probe does not
// get there either, the call never reached the server and is not an attempt (Task 10 keeps the connection).

/// The URLError codes of a call that did not get out. `.timedOut` is in because a Wi-Fi without internet usually
/// gives that on iOS; the probe tells a cut from a slow model.
private let networkCodes: Set<URLError.Code> = [
    .notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .timedOut,
    .dataNotAllowed, .internationalRoamingOff,
]

/// Firestore's `FirestoreErrorCode.unavailable`, matched by domain and code so TizaCore needs no Firebase.
private let firestoreDomain = "FIRFirestoreErrorDomain"
private let firestoreUnavailable = 14

/// How deep `isNetworkFailure` follows `NSUnderlyingErrorKey`: far beyond any real chain, and a guard against a cycle.
private let maxDepth = 32

/// Whether `error` says the call did not reach the server through the network: one of the URLErrors of plan D6 or
/// Firestore `unavailable`, the error itself or any error under it by `NSUnderlyingErrorKey`, at any depth.
public func isNetworkFailure(_ error: any Error) -> Bool {
    var current: NSError? = error as NSError
    var depth = 0
    while let ns = current, depth < maxDepth {
        if ns.domain == NSURLErrorDomain && networkCodes.contains(URLError.Code(rawValue: ns.code)) { return true }
        if ns.domain == firestoreDomain && ns.code == firestoreUnavailable { return true }
        current = (ns.userInfo[NSUnderlyingErrorKey] as? any Error).map { $0 as NSError }
        depth += 1
    }
    return false
}

/// The probe's first wait; each probe that does not get there doubles the next one, up to `probeMaxMs`.
private let probeFirstMs: Double = 15_000
private let probeMaxMs: Double = 60_000

/// The wait before probe number `attempt` (from 0) of a cut: 15 000 · 2^attempt ms, up to 60 000.
public func probeDelay(attempt: Int) -> Double {
    min(probeFirstMs * pow(2, Double(attempt)), probeMaxMs)
}
