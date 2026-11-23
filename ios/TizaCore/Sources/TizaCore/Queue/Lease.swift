// The decisions of the claim transactions of web/src/data/repo.ts (lease and releaseClaim), and the slip fields the
// repository writes outside putCapture, as updates of one field written by the documents' own codecs.

/// What the claim transaction does with the slip the server has (`server`, nil if it does not exist), as the web's
/// lease: `offline` if this device's cache already shows the capture `captureId` (`cachedCaptureId`, the cached
/// slip's, nil if it is not in the cache) and the server shows another or none, since the server lacks what this
/// device wrote; `stale` without a slip or with another capture; `taken` while another device's claim lasts;
/// otherwise `claimed`, with the claim to write: this device's, until `now + leaseMs`, as an integer time (ruling R7a).
public func leaseDecision(
    cachedCaptureId: String?, server: SlipDoc?, captureId: String, deviceId: String, now: Double
) -> (result: ClaimResult, claim: SlipClaim?) {
    if serverLacksOwnCapture(cachedCaptureId: cachedCaptureId, server: server, captureId: captureId) {
        return (.offline, nil)
    }
    guard let server else { return (.stale, nil) }
    switch claimDecision(server, captureId: captureId, deviceId: deviceId, now: now) {
    case .stale: return (.stale, nil)
    case .taken: return (.taken, nil)
    case .claim: return (.claimed, SlipClaim(deviceId: deviceId, until: (now + leaseMs).rounded()))
    }
}

/// Whether the server lacks the capture `captureId` that this device's cache already shows (`cachedCaptureId`, nil if
/// the slip is not in the cache): a capture written here that has not reached the server yet. A transaction reads the
/// server, ahead of this device's own write queue, so right after a capture it finds the slip's old capture or none.
/// It is the transaction's only `offline`: the repository then waits for the slip's own writes to reach the server and
/// tries again, since reading without a claim would let another device claim and read the same capture once it lands.
public func serverLacksOwnCapture(cachedCaptureId: String?, server: SlipDoc?, captureId: String) -> Bool {
    let cachedIsCurrent = cachedCaptureId.map { codeUnitEqual($0, captureId) } ?? false
    let serverIsCurrent = server.map { codeUnitEqual($0.captureId, captureId) } ?? false
    return cachedIsCurrent && !serverIsCurrent
}

/// Whether releasing drops the server's claim: only the very claim the releasing store wrote (`mine`: this device's,
/// with the `until` of its last claim or renewal). The web checks the device only; on the iPhone an engine stopped by
/// the background releases in the background, and by then a newer engine of this same device may have claimed the slip
/// again, with a later `until`: that claim stays.
public func releasesClaim(_ server: SlipDoc?, mine: SlipClaim) -> Bool {
    guard let claim = server?.claim else { return false }
    return codeUnitEqual(claim.deviceId, mine.deviceId) && claim.until == mine.until
}

extension SlipDoc {
    /// Only `claim`, as `data()` writes it: the claim, or null to release it.
    public static func claimUpdate(_ claim: SlipClaim?) -> [String: Any] {
        ["claim": storedNullable(claim) { $0.data() }]
    }

    /// Only `attempts`, as the web's saveAttempts.
    public static func attemptsUpdate(_ attempts: SlipAttempts) -> [String: Any] {
        ["attempts": attempts.data()]
    }

    /// Only `cloudRearm`, as the web's rearmCloudReads: it replaces the previous mark.
    public static func cloudRearmUpdate(_ rearm: CloudRearm) -> [String: Any] {
        ["cloudRearm": rearm.data()]
    }
}
