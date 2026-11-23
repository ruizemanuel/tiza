// The decisions of the claim transactions of web/src/data/repo.ts (lease and releaseClaim), and the slip fields the
// repository writes outside putCapture, as updates of one field written by the documents' own codecs.

/// What the claim transaction does with the slip the server has (`server`, nil if it does not exist), as the web's
/// lease: `offline` if the cache is ahead of the server (cacheAheadOfServer: this device's capture has not reached
/// it); `stale` without a slip or with another capture, the cache behind the server included; `taken` while another
/// device's claim lasts; otherwise `claimed`, with the claim to write: this device's, until `now + leaseMs`, as an
/// integer time (ruling R7a). `cachedCaptureId` is the cached slip's capture, nil if the slip is not in the cache, and
/// `cachedPendingWrites` whether the cache has writes of this device on it that the server has not confirmed.
public func leaseDecision(
    cachedCaptureId: String?, cachedPendingWrites: Bool, server: SlipDoc?, captureId: String, deviceId: String,
    now: Double
) -> (result: ClaimResult, claim: SlipClaim?) {
    if cacheAheadOfServer(
        cachedCaptureId: cachedCaptureId, cachedPendingWrites: cachedPendingWrites, server: server,
        captureId: captureId)
    {
        return (.offline, nil)
    }
    guard let server else { return (.stale, nil) }
    switch claimDecision(server, captureId: captureId, deviceId: deviceId, now: now) {
    case .stale: return (.stale, nil)
    case .taken: return (.taken, nil)
    case .claim: return (.claimed, SlipClaim(deviceId: deviceId, until: (now + leaseMs).rounded()))
    }
}

/// Whether this device's cache is ahead of the server on the slip: it shows the capture `captureId`, with writes of
/// this device the server has not confirmed (`cachedPendingWrites`), and the server shows another capture or none. That
/// is a capture written here that has not reached the server yet: a transaction reads the server, ahead of this
/// device's own write queue, so right after a capture it finds the slip's old capture or none. It is the transaction's
/// only `offline`, and the repository then waits for the slip's own writes and tries again.
///
/// Without pending writes the cache is behind, not ahead: another device replaced the capture on the server and this
/// device has not heard yet. Waiting would change nothing, so leaseDecision says `stale`.
public func cacheAheadOfServer(
    cachedCaptureId: String?, cachedPendingWrites: Bool, server: SlipDoc?, captureId: String
) -> Bool {
    let cachedIsCurrent = cachedCaptureId.map { codeUnitEqual($0, captureId) } ?? false
    let serverIsCurrent = server.map { codeUnitEqual($0.captureId, captureId) } ?? false
    return cachedIsCurrent && cachedPendingWrites && !serverIsCurrent
}

/// Room left in the claim deadline for the second transaction after the wait for this device's own capture.
public let leaseRetryReserveMs: Double = 3_000

/// How long a claim requested at `claimRequestedAt` may still wait, at `now`, for this device's own capture to reach
/// the server: what the engine's claim deadline (`claimTimeoutMs`) leaves, minus `leaseRetryReserveMs` for the second
/// transaction; 0 when that is spent. So the lease answers within the deadline, and the engine does not give up on a
/// claim that is still waiting.
public func ownCaptureWaitMs(claimRequestedAt: Double, now: Double) -> Double {
    max(0, claimTimeoutMs - leaseRetryReserveMs - (now - claimRequestedAt))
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
