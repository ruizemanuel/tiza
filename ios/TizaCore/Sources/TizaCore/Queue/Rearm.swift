// Port of web/src/reading/rearm.ts. The `rearm` cases of web.json are the contract.
//
// "Read now in the cloud" is a new request (final review, M3): it re-arms, once per request, the exhausted cloud keys
// of the ticket's open slips, for their current capture. The shared retry rules (`recordAttempt`, `planSlip`) do not
// change: the engine hands them a log with the mark applied.
//
// - The read page writes on every slip with some exhausted cloud key its mark (`cloudRearm`): which keys, and how they
//   stood on the request (count and `nextAt`, the time of the attempt that exhausted them). It stays saved, so a
//   reload does not undo it, and every device's engine sees it.
// - The engine applies the mark before planning: a key still exhausted as the mark describes it starts over (count 0,
//   not exhausted). Its failures and models stay: the failed calls are still counted. Once the log is saved, that key
//   no longer matches the mark, and if it runs out again it does so at another time: the mark does not re-arm it
//   again. One round per request.

/// JavaScript's `key.startsWith('cloud:')`, by code units.
private func isCloudKey(_ key: String) -> Bool {
    key.utf16.starts(with: "cloud:".utf16)
}

/// The mark of a request for the slip: its exhausted cloud keys in the current capture, or nil if it has none.
public func cloudRearmFor(_ slip: SlipDoc) -> CloudRearm? {
    var keys: [String: RearmKey] = [:]
    for (key, a) in storedAttempts(slip).log where isCloudKey(key) && a.exhausted {
        keys[key] = RearmKey(count: a.count, nextAt: a.nextAt)
    }
    return keys.isEmpty ? nil : CloudRearm(captureId: slip.captureId, keys: keys)
}

/// `log` (of the capture `captureId`) with the mark applied: every key the mark names that is still exhausted with
/// the same count and the same `nextAt` goes back to count 0, not exhausted.
public func applyCloudRearm(_ log: AttemptLog, _ rearm: CloudRearm?, captureId: String) -> AttemptLog {
    guard let rearm, codeUnitEqual(rearm.captureId, captureId) else { return log }
    var out = log
    for (key, mark) in rearm.keys {
        guard var a = log[key], a.exhausted, a.count == mark.count, a.nextAt == mark.nextAt else { continue }
        a.count = 0
        a.exhausted = false
        out[key] = a
    }
    return out
}

/// For the read page: whether the cloud recipe has something to read in the slip, now or after a wait, with the saved
/// mark and the one the page just asked for (`pending`, which may not have arrived yet). A settled slip, or one with
/// a recorded reading (the web's demo), has nothing: the engine does not take it to the cloud either. It does not
/// depend on the time: a planned call and one that waits count the same, and an exhausted key is so at any time.
public func cloudWorkLeft(_ q: QueueSlip, pending: CloudRearm?, lists: ModelLists, policy: ConsensusPolicy) -> Bool {
    if !readingOpen(q) || q.readings.contains(where: { $0.reading.source == .recorded }) { return false }
    let captureId = q.slip.captureId
    let (log, exhaustedBoxes) = storedAttempts(q.slip)
    let armed = applyCloudRearm(applyCloudRearm(log, q.slip.cloudRearm, captureId: captureId), pending, captureId: captureId)
    var armedSlip = q
    armedSlip.slip.attempts = SlipAttempts(captureId: captureId, log: armed, exhaustedBoxes: exhaustedBoxes)
    let plan = slipStates(armedSlip, decision: .cloud, lists: lists, policy: policy, online: true, now: 0).plan
    return !plan.calls.isEmpty || plan.wakeAt != nil
}
