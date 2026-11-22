// What the iPhone's read page shows of a ticket, as web/src/app/pages/Read.tsx, from the slips' documents alone: each
// box's status (displayStates with the saved exhaustedBoxes, so every device sees the same), one status line by the
// ticket's recipe, and "Read now in the cloud". On the iPhone the recipe is cloud, wait or none (plan D5).

/// The status line of the read page. Its texts are the web's where the web has one.
public enum ReadStatusLine: Equatable, Sendable {
    /// The engine is reading: "Reading 3 of 12 in the cloud". `done` and `total` count the whole queue, as the web's.
    case reading(done: Int, total: Int)
    /// "Next readings: in the cloud".
    case nextInCloud
    /// "Automatic" with the computer active in the last 24 hours: it will read these slips.
    case waitingForComputer
    /// No image may go to the cloud ("Only my devices", or the project's switch off): the slips wait for the computer.
    case waitingForComputerDevicesOnly
    /// "No connection: the slips wait".
    case offline
    /// No device can read the slips: the page offers to enter the answers by hand.
    case noReader
}

/// The status line: why the slips wait, if some box waits for a reading and the recipe does not read now (the web's
/// notice); otherwise the engine's progress while it reads (its last slip read, `slipId`, not nil); otherwise what
/// comes next with the cloud recipe. The wait comes first: it is about this ticket, and the progress may be of another
/// one. `imagesToCloud` tells the two waits for the computer apart. nil: nothing to say (the local recipe does not
/// exist on the iPhone).
public func readStatusLine(decision: RecipeDecision, imagesToCloud: Bool, waiting: Bool, progress: EngineProgress?)
    -> ReadStatusLine?
{
    if waiting {
        switch decision {
        case .wait(.offline): return .offline
        case .wait(.waitingForComputer): return imagesToCloud ? .waitingForComputer : .waitingForComputerDevicesOnly
        case .none: return .noReader
        case .cloud, .local: break
        }
    }
    if let progress, progress.slipId != nil, progress.recipe == .cloud {
        return .reading(done: progress.done, total: progress.total)
    }
    return decision == .cloud ? .nextInCloud : nil
}

/// "Read now in the cloud" on the read page.
public enum CloudOffer: Equatable, Sendable {
    /// No button: images may not go to the cloud, or pressing it would give the cloud nothing to read.
    case hidden
    /// The button. `nothingLeft`: the ticket was sent to the cloud before and that request has nothing left to read
    /// ("No cloud reading is left to try"); a new one would.
    case button(nothingLeft: Bool)
    /// The ticket was sent to the cloud in this session and the cloud still has something to read in it.
    case reading
}

/// Whether to offer "Read now in the cloud" (spec §6.4): if images may go to the cloud and pressing it would give the
/// cloud something to read in some slip, that is, `cloudWorkLeft` with the marks it would write (cloudRearmFor), so a
/// slip whose cloud readings ran out offers it too. Once pressed (`forced`), while the cloud has something left with
/// the saved marks and the ones the page asked for (`pending`, which may not have arrived yet), the page says the slips
/// are read in the cloud, as the web's.
public func cloudOffer(
    _ slips: [QueueSlip], forced: Bool, pending: [String: CloudRearm], imagesToCloud: Bool, lists: ModelLists,
    policy: ConsensusPolicy
) -> CloudOffer {
    guard imagesToCloud else { return .hidden }
    if forced && slips.contains(where: { cloudWorkLeft($0, pending: pending[$0.id], lists: lists, policy: policy) }) {
        return .reading
    }
    let wouldRead = slips.contains { cloudWorkLeft($0, pending: cloudRearmFor($0.slip), lists: lists, policy: policy) }
    return wouldRead ? .button(nothingLeft: forced) : .hidden
}

/// The marks "Read now in the cloud" writes, by slip id: those of the slips that may still lack a reading and have
/// some exhausted cloud key, as the web's readInCloud.
public func cloudRearmMarks(_ slips: [QueueSlip]) -> [String: CloudRearm] {
    var marks: [String: CloudRearm] = [:]
    for q in slips where readingOpen(q) {
        if let mark = cloudRearmFor(q.slip) { marks[q.id] = mark }
    }
    return marks
}

/// What the read page shows.
public struct ReadPageState: Equatable, Sendable {
    /// Per slip, in the order given, each box's status.
    public var statuses: [[DisplayStatus]]
    public var line: ReadStatusLine?
    public var offer: CloudOffer

    public init(statuses: [[DisplayStatus]], line: ReadStatusLine?, offer: CloudOffer) {
        self.statuses = statuses
        self.line = line
        self.offer = offer
    }
}

/// The read page of a ticket: `slips` are its slips with the readings of their current captures (queueSlip),
/// `routing` the iPhone's (iosRouting), `forced` whether the teacher sent this ticket to the cloud in this session,
/// `pending` the marks the page wrote and `progress` the engine's last.
public func readPageState(
    _ slips: [QueueSlip], routing: RoutingInput, forced: Bool, pending: [String: CloudRearm], progress: EngineProgress?,
    config: TizaConfig
) -> ReadPageState {
    let policy = ConsensusPolicy(arbiterAutoAccept: config.arbiterAutoAccept)
    let statuses = slips.map { q in
        let log = storedAttempts(q.slip).log
        return displayStates(q.slip, readings: q.readings, types: q.types, policy: policy).map {
            displayStatus($0, log: log)
        }
    }
    let waiting = statuses.joined().contains { $0 == .pending || $0 == .pendingRetrying }
    var input = routing
    input.forceCloud = forced
    let toCloud = imagesToCloud(preference: input.preference, cloudImagesEnabled: input.cloudImagesEnabled)
    return ReadPageState(
        statuses: statuses,
        line: readStatusLine(decision: chooseRecipe(input), imagesToCloud: toCloud, waiting: waiting, progress: progress),
        offer: cloudOffer(
            slips, forced: forced, pending: pending, imagesToCloud: toCloud, lists: config.models, policy: policy))
}
