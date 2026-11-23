// Port of web/src/app/results/transparency.ts: the transparency panel of a ticket (spec §9), how each box was settled
// and how many reading calls went to each route. It only counts: it claims nothing that was not measured. A call that
// did not go out (offline, or stopped by the demo's cap) is not in the attempt log, so it does not count as failed.
// The `results` cases of web.json are the contract.

/// Reading calls that answered, by the source of their readings, and the failures of the attempt logs.
public struct CallCounts: Equatable, Sendable {
    public var onDevice: Int
    public var inCloud: Int
    public var recorded: Int
    public var failed: Int

    public init(onDevice: Int, inCloud: Int, recorded: Int, failed: Int) {
        self.onDevice = onDevice
        self.inCloud = inCloud
        self.recorded = recorded
        self.failed = failed
    }
}

public struct TransparencyCounts: Equatable, Sendable {
    /// `accepted` and `blank`: two readings agreed.
    public var consensus: Int
    public var arbitrated: Int
    /// The teacher settled them.
    public var reviewed: Int
    public var pending: Int
    /// `disputed` and `needs_review`.
    public var toReview: Int
    public var calls: CallCounts

    public init(consensus: Int, arbitrated: Int, reviewed: Int, pending: Int, toReview: Int, calls: CallCounts) {
        self.consensus = consensus
        self.arbitrated = arbitrated
        self.reviewed = reviewed
        self.pending = pending
        self.toReview = toReview
        self.calls = calls
    }
}

/// The panel's counts. `states`, the boxes of the current slips. Each batch of `batches` is a call that answered,
/// counted by the source of its readings (the engine saves one batch per call, all of one source); the teacher's
/// batches are not calls: their boxes count in `reviewed`. `failed` adds the failures of the attempt logs (`logs`),
/// local and cloud.
public func transparencyCounts(_ states: [BoxState], batches: [ReadingBatchDoc], logs: [AttemptLog])
    -> TransparencyCounts
{
    func count(_ statuses: BoxStatus...) -> Int {
        states.filter { statuses.contains($0.status) }.count
    }
    var calls = CallCounts(onDevice: 0, inCloud: 0, recorded: 0, failed: 0)
    for batch in batches {
        switch batch.readings.first?.reading.source {
        case .onDevice?: calls.onDevice += 1
        case .inCloud?: calls.inCloud += 1
        case .recorded?: calls.recorded += 1
        case .teacher?, nil: break
        }
    }
    for log in logs {
        for attempts in log.values { calls.failed += attempts.failures }
    }
    return TransparencyCounts(
        consensus: count(.accepted, .blank), arbitrated: count(.arbitrated), reviewed: count(.reviewed),
        pending: count(.pending), toReview: count(.disputed, .needsReview), calls: calls)
}
