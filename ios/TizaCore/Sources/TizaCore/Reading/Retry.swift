// Port of shared/src/reading/retry.ts. The vectors of shared/vectors/retry.json are the contract.

/// Attempts per key, the first one included (spec §6.4, "Cloud failures").
public let maxAttempts = 4
/// The wait after attempts 1, 2 and 3, whether they failed or not.
public let retryWaitsMs: [Double] = [60_000, 240_000, 900_000]
/// The deadline of each cloud call. When it runs out, the call is a `model_error`.
public let cloudTimeoutMs: Double = 60_000
/// The deadline of each call to Nano.
public let onDeviceTimeoutMs: Double = 120_000
/// The least time between two calls to the same model: 15 calls per minute per model (R4).
public let modelMinIntervalMs: Double = 4_000
/// The task failures that are retried. Any other one exhausts the key at once.
public let retryableFailures = ["model_error", "bad_json"]

/// The roles that read one box per call, and so carry its number in the key.
private func perBox(_ role: ReaderRole) -> Bool {
    role == .nanoPerBox || role == .cloudArbiter
}

private func isCloud(_ role: ReaderRole) -> Bool {
    switch role {
    case .cloudBoxesView, .cloudBoxesViewReversed, .cloudArbiter: true
    case .nanoPerBox, .nanoBoxesView, .teacher: false
    }
}

/// The key of the attempt log: the role for the views; `role#n` for `nano:per_box` and `cloud:arbiter`, which must
/// be given the box number.
public func attemptKey(_ role: ReaderRole, box: Int? = nil) -> String {
    guard perBox(role) else { return role.rawValue }
    guard let box else { preconditionFailure("the key of \(role.rawValue) needs the box number") }
    return "\(role.rawValue)#\(box)"
}

public struct RoleAttempts: Equatable, Sendable {
    public var count: Int
    public var failures: Int
    /// Epoch ms from which the key may be called again.
    public var nextAt: Double
    public var exhausted: Bool
    public var lastFailure: String?
    /// The model of each attempt, in order.
    public var models: [String]

    public init(count: Int, failures: Int, nextAt: Double, exhausted: Bool, lastFailure: String?, models: [String]) {
        self.count = count
        self.failures = failures
        self.nextAt = nextAt
        self.exhausted = exhausted
        self.lastFailure = lastFailure
        self.models = models
    }
}

/// Attempts by `attemptKey`.
public typealias AttemptLog = [String: RoleAttempts]

/// The ordered lists of cloud models from Remote Config.
public struct ModelLists: Equatable, Sendable {
    /// `cloud:boxes_view`.
    public var reader1: [String]
    /// `cloud:boxes_view_reversed`.
    public var reader2: [String]
    /// `cloud:arbiter`.
    public var arbiter: [String]

    public init(reader1: [String], reader2: [String], arbiter: [String]) {
        self.reader1 = reader1
        self.reader2 = reader2
        self.arbiter = arbiter
    }
}

public enum AttemptOutcome: Equatable, Sendable {
    case ok, failed(String)
}

/// Walks `list` from position `attempt % n` and returns the first model not in `avoid`. If all of them are, the one
/// at position `attempt % n`. nil with an empty list. `attempt` is a count, never negative.
public func pickModel(_ list: [String], avoid: [String], attempt: Int) -> String? {
    let n = list.count
    guard n > 0 else { return nil }
    let start = attempt % n
    for i in 0..<n {
        let model = list[(start + i) % n]
        if !codeUnitContains(avoid, model) { return model }
    }
    return list[start]
}

/// Records an attempt of `key` and returns a new log. The key is exhausted by a failure that is not retried or on
/// reaching the cap, and once exhausted it stays so: the late result of a call that was already running does not
/// reopen it. Exhausted, `nextAt` is `now`. Otherwise it waits `retryWaitsMs[count - 1]`; a success waits too,
/// because a reread with another model may follow (D7), and the cap ends that cycle.
public func recordAttempt(_ log: AttemptLog, key: String, outcome: AttemptOutcome, model: String, now: Double)
    -> AttemptLog
{
    let prev = log[key]
    let count = (prev?.count ?? 0) + 1
    let failure: String?
    switch outcome {
    case .ok: failure = nil
    case .failed(let reason): failure = reason
    }
    let notRetried = failure.map { !codeUnitContains(retryableFailures, $0) } ?? false
    let exhausted = prev?.exhausted == true || notRetried || count >= maxAttempts
    var next = log
    next[key] = RoleAttempts(
        count: count,
        failures: (prev?.failures ?? 0) + (failure == nil ? 0 : 1),
        nextAt: exhausted ? now : now + retryWaitsMs[count - 1],
        exhausted: exhausted,
        lastFailure: failure,
        models: (prev?.models ?? []) + [model])
    return next
}

public struct BoxPlanInput: Sendable {
    public var n: Int
    public var type: AnswerType
    public var readings: [Reading]
    public var cropFlagged: Bool

    public init(n: Int, type: AnswerType, readings: [Reading], cropFlagged: Bool) {
        self.n = n
        self.type = type
        self.readings = readings
        self.cropFlagged = cropFlagged
    }
}

public struct PlannedCall: Equatable, Sendable {
    /// Never `teacher`.
    public var role: ReaderRole
    public var model: String
    /// Ascending; a view lists every box of the slip.
    public var boxes: [Int]

    public init(role: ReaderRole, model: String, boxes: [Int]) {
        self.role = role
        self.model = model
        self.boxes = boxes
    }
}

public struct SlipPlan: Equatable, Sendable {
    /// In the order the engine runs them.
    public var calls: [PlannedCall]
    /// The least `nextAt` among the calls that wait; nil if none waits.
    public var wakeAt: Double?
    /// Pending boxes with no call left that could complete them.
    public var exhaustedBoxes: [Int]

    public init(calls: [PlannedCall], wakeAt: Double?, exhaustedBoxes: [Int]) {
        self.calls = calls
        self.wakeAt = wakeAt
        self.exhaustedBoxes = exhaustedBoxes
    }
}

/// What happens in this plan to a call that is needed.
private enum CallStatus: Equatable {
    case planned(String), waiting, exhausted, offline
}

private struct SlipBox {
    let input: BoxPlanInput
    let state: BoxState
    var n: Int { input.n }
    var readings: [Reading] { input.readings }
}

private let cloudPrimary: [ReaderRole] = [.cloudBoxesView, .cloudBoxesViewReversed]

private func has(_ b: SlipBox, _ role: ReaderRole) -> Bool {
    b.readings.contains { $0.readerId == role }
}

/// A box needs a role if the teacher did not resolve it and it has no reading of that role.
private func needs(_ b: SlipBox, _ role: ReaderRole) -> Bool {
    b.state.status != .reviewed && !has(b, role)
}

private func sameModelPending(_ b: SlipBox) -> Bool {
    b.state.status == .pending && b.state.reason == .sameModel
}

/// The models, without repeats and in order, of the readings of those roles.
private func modelsOf(_ readings: [Reading], _ roles: [ReaderRole]) -> [String] {
    var out: [String] = []
    for r in readings where roles.contains(r.readerId) && !codeUnitContains(out, r.model) { out.append(r.model) }
    return out
}

/// The calls a slip still needs, by recipe and attempt log (spec §6.4, "Cloud failures"). With `wait` or `none`
/// there is nothing to do. It never plans a cloud call while offline; such a call counts neither as exhausted nor as
/// a wait.
public func planSlip(
    _ decision: RecipeDecision, boxes: [BoxPlanInput], log: AttemptLog, lists: ModelLists, policy: ConsensusPolicy,
    online: Bool, now: Double
) -> SlipPlan {
    switch decision {
    case .local, .cloud: break
    case .wait, .none: return SlipPlan(calls: [], wakeAt: nil, exhaustedBoxes: [])
    }

    let slip = boxes.sorted { $0.n < $1.n }.map {
        SlipBox(
            input: $0,
            state: resolveBox($0.type, $0.readings, policy, BoxContext(cropFlagged: $0.cropFlagged, retriesExhausted: false)))
    }
    let allBoxes = slip.map(\.n)
    let slipReadings = slip.flatMap(\.readings)
    var calls: [PlannedCall] = []
    var waits: [Double] = []
    var completers: [Int: [CallStatus]] = [:]  // the calls that would complete each box
    for n in allBoxes { completers[n] = [] }

    /// The model of a cloud call (D7), or nil if the key counts as exhausted for this plan.
    func cloudModel(_ key: String, _ list: [String], _ avoid: [String], reread: Bool) -> String? {
        let k = log[key]?.count ?? 0
        guard let picked = pickModel(list, avoid: avoid, attempt: k) else { return nil }  // empty list
        if reread { return codeUnitContains(avoid, picked) ? nil : picked }  // the same model again completes no pair
        return k <= 1 ? picked : list[k % list.count]
    }

    func status(_ role: ReaderRole, _ key: String, _ model: () -> String?) -> CallStatus {
        if isCloud(role) && !online { return .offline }
        let attempts = log[key]
        if attempts?.exhausted == true { return .exhausted }
        if let attempts, attempts.nextAt > now {
            waits.append(attempts.nextAt)
            return .waiting
        }
        return model().map(CallStatus.planned) ?? .exhausted
    }

    /// A view, if some box needs it: it reads the whole slip in a single call.
    func view(_ role: ReaderRole, _ needed: [SlipBox], _ model: () -> String?) {
        if needed.isEmpty { return }
        let s = status(role, role.rawValue, model)
        for b in needed { completers[b.n, default: []].append(s) }
        if case .planned(let m) = s { calls.append(PlannedCall(role: role, model: m, boxes: allBoxes)) }
    }

    if case .local(let reading2, let arbiter) = decision {
        var ready: [Int] = []
        for b in slip where needs(b, .nanoPerBox) {
            let s = status(.nanoPerBox, attemptKey(.nanoPerBox, box: b.n)) { onDeviceModel }
            completers[b.n, default: []].append(s)
            if case .planned = s { ready.append(b.n) }
        }
        if !ready.isEmpty { calls.append(PlannedCall(role: .nanoPerBox, model: onDeviceModel, boxes: ready)) }

        switch reading2 {
        case .nano:
            view(.nanoBoxesView, slip.filter { needs($0, .nanoBoxesView) }) { onDeviceModel }
        case .cloud:
            let avoid = modelsOf(slipReadings, [.cloudBoxesViewReversed])
            view(.cloudBoxesView, slip.filter { needs($0, .cloudBoxesView) }) {
                cloudModel(attemptKey(.cloudBoxesView), lists.reader1, avoid, reread: false)
            }
        }

        if arbiter {
            for b in slip where b.state.status == .disputed && !has(b, .cloudArbiter) {
                let key = attemptKey(.cloudArbiter, box: b.n)
                let avoid = modelsOf(b.readings, cloudPrimary)
                let s = status(.cloudArbiter, key) { cloudModel(key, lists.arbiter, avoid, reread: false) }
                if case .planned(let m) = s { calls.append(PlannedCall(role: .cloudArbiter, model: m, boxes: [b.n])) }
            }
        }
    } else {
        let avoidC = modelsOf(slipReadings, [.cloudBoxesViewReversed])
        view(.cloudBoxesView, slip.filter { needs($0, .cloudBoxesView) }) {
            cloudModel(attemptKey(.cloudBoxesView), lists.reader1, avoidC, reread: false)
        }

        // A same-model pair has both views: if no box needs the reversed one, this is a reread.
        let reread = !slip.contains { needs($0, .cloudBoxesViewReversed) }
        let avoidD = modelsOf(slipReadings, [.cloudBoxesView])
        view(.cloudBoxesViewReversed, slip.filter { needs($0, .cloudBoxesViewReversed) || sameModelPending($0) }) {
            cloudModel(attemptKey(.cloudBoxesViewReversed), lists.reader2, avoidD, reread: reread)
        }
    }

    return SlipPlan(
        calls: calls,
        wakeAt: waits.min(),
        // A disputed box whose arbiter is exhausted does not count: it already goes to review.
        exhaustedBoxes: slip.filter { b in
            b.state.status == .pending && (completers[b.n] ?? []).allSatisfy { $0 == .exhausted }
        }.map(\.n))
}
