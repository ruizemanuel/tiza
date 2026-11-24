// Port of web/src/reading/boxStates.ts. The `boxStates` cases of web.json are the contract.
//
// The state of a slip's boxes, two ways over the same rules (resolveBox):
// - `slipStates`, for the engine: it makes this device's plan and gives resolveBox the boxes that plan finds
//   exhausted.
// - `displayStates`, for the screens: it uses the `exhaustedBoxes` the engine saved with the current capture, so it
//   does not depend on the recipe of the device that looks.

/// The saved attempt log and its exhausted boxes, only if they are of the current capture; otherwise empty.
public func storedAttempts(_ slip: SlipDoc) -> (log: AttemptLog, exhaustedBoxes: [Int]) {
    guard codeUnitEqual(slip.attempts.captureId, slip.captureId) else { return ([:], []) }
    return (slip.attempts.log, slip.attempts.exhaustedBoxes)
}

/// One box per type, from 1 on, with its readings and the printed-border flag of its crop. `cropFlags` is not tied
/// to the number of types: a missing flag is false, as the web's `cropFlags[i] === true`.
private func boxInputs(_ slip: SlipDoc, _ readings: [BoxReading], _ types: [AnswerType]) -> [BoxPlanInput] {
    types.enumerated().map { i, type in
        BoxPlanInput(
            n: i + 1, type: type, readings: readings.filter { $0.box == i + 1 }.map(\.reading),
            cropFlagged: i < slip.cropFlags.count && slip.cropFlags[i])
    }
}

private func resolveAll(_ boxes: [BoxPlanInput], _ policy: ConsensusPolicy, _ exhaustedBoxes: [Int]) -> [BoxState] {
    boxes.map {
        resolveBox(
            $0.type, $0.readings, policy,
            BoxContext(cropFlagged: $0.cropFlagged, retriesExhausted: exhaustedBoxes.contains($0.n)))
    }
}

/// The engine: this device's plan (planSlip) and the states with that plan's exhausted boxes. Also `cloudWorkLeft`
/// (Rearm.swift), so the read page knows whether the cloud recipe has something to read.
public func slipStates(
    _ q: QueueSlip, decision: RecipeDecision, lists: ModelLists, policy: ConsensusPolicy, online: Bool, now: Double
) -> (states: [BoxState], plan: SlipPlan) {
    let boxes = boxInputs(q.slip, q.readings, q.types)
    let plan = planSlip(
        decision, boxes: boxes, log: storedAttempts(q.slip).log, lists: lists, policy: policy, online: online, now: now)
    return (resolveAll(boxes, policy, plan.exhaustedBoxes), plan)
}

/// The screens: the states with the saved `exhaustedBoxes`. `readings`, the current capture's.
public func displayStates(_ slip: SlipDoc, readings: [BoxReading], types: [AnswerType], policy: ConsensusPolicy)
    -> [BoxState]
{
    resolveAll(boxInputs(slip, readings, types), policy, storedAttempts(slip).exhaustedBoxes)
}

/// Why a box goes to review while another reading can still settle it: a recipe ran out of attempts.
private let rereadable: [BoxReason] = [.retriesExhausted, .sameModel]

/// Whether the slip may still lack a reading: some box pending, disputed without an arbiter, or to review because the
/// attempts ran out (`retries_exhausted`, `same_model`), which belong to the recipe it was read with: another recipe
/// or "Read now in the cloud" can finish it. To review because an arbiter does not confirm, a printed border, a Nano
/// `word` or an improper fraction without a whole part (`improper_fraction`: in set B both cloud models made the same
/// mistake), another reading changes nothing. It does not depend on the policy: `arbiterAutoAccept` only moves a box
/// with an arbiter between settled states (`arbitrated`, or `needs_review` with `arbiter_unconfirmed` or
/// `improper_fraction`).
public func readingOpen(_ q: QueueSlip) -> Bool {
    displayStates(q.slip, readings: q.readings, types: q.types, policy: ConsensusPolicy(arbiterAutoAccept: false))
        .contains {
            $0.status == .pending || $0.status == .disputed
                || ($0.status == .needsReview && $0.reason.map(rereadable.contains) == true)
        }
}

/// What the screens show.
public enum DisplayStatus: String, Sendable {
    case accepted, blank, arbitrated, reviewed, pending, pendingRetrying = "pending_retrying", toReview = "to_review"
}

/// `disputed` and `needs_review` go to review. A `pending` is "pending, retrying" (spec §6.4) if it is a same-model
/// pair or if some key of `log` has failures and is not exhausted.
public func displayStatus(_ state: BoxState, log: AttemptLog) -> DisplayStatus {
    switch state.status {
    case .disputed, .needsReview:
        return .toReview
    case .pending:
        let retrying = state.reason == .sameModel || log.values.contains { $0.failures > 0 && !$0.exhausted }
        return retrying ? .pendingRetrying : .pending
    case .accepted: return .accepted
    case .blank: return .blank
    case .arbitrated: return .arbitrated
    case .reviewed: return .reviewed
    }
}

/// The real sources and the models of some readings: the sources without repeats in the order ON_DEVICE, IN_CLOUD,
/// RECORDED; the models without repeats, in the order of the readings.
public struct ReadingSources: Equatable, Sendable {
    public var sources: [InferenceSource]
    public var models: [String]

    public init(sources: [InferenceSource], models: [String]) {
        self.sources = sources
        self.models = models
    }
}

private let sourceOrder: [InferenceSource] = [.onDevice, .inCloud, .recorded]

/// The later of two arbiters, in resolveBox's total order: `at`, `raw` (by code units) and the mark (the role is the
/// same). On a tie, `b`, which comes after: resolveBox takes the last one of a stable order.
private func laterArbiter(_ a: Reading, _ b: Reading) -> Reading {
    if a.at != b.at { return a.at > b.at ? a : b }
    if !codeUnitEqual(a.raw, b.raw) { return codeUnitLess(b.raw, a.raw) ? a : b }
    return a.illegible && !b.illegible ? a : b
}

private func summarize(_ readings: [Reading]) -> ReadingSources {
    let machine = readings.filter { sourceOrder.contains($0.source) }
    var models: [String] = []
    for r in machine where !codeUnitContains(models, r.model) { models.append(r.model) }
    return ReadingSources(sources: sourceOrder.filter { s in machine.contains { $0.source == s } }, models: models)
}

/// The real sources and the models of the readings that back a box's state: the two primaries resolveBox compares
/// (primaryReadings) and the last arbiter. The source labels come from here, never from the recipe.
public func boxSources(_ readings: [Reading]) -> ReadingSources {
    let backing = primaryReadings(readings)
    let arbiter = readings.filter { $0.kind == .arbiter }.reduce(nil as Reading?) { last, r in
        last.map { laterArbiter($0, r) } ?? r
    }
    return summarize(arbiter.map { backing + [$0] } ?? backing)
}

/// The union of each box's `boxSources`, in box order.
public func slipSources(_ readings: [BoxReading]) -> ReadingSources {
    let boxes = Set(readings.map(\.box)).sorted()
    let parts = boxes.map { n in boxSources(readings.filter { $0.box == n }.map(\.reading)) }
    var models: [String] = []
    for model in parts.flatMap(\.models) where !codeUnitContains(models, model) { models.append(model) }
    return ReadingSources(sources: sourceOrder.filter { s in parts.contains { $0.sources.contains(s) } }, models: models)
}
