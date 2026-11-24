// Port of shared/src/reading/types.ts: a reading of one answer box and the state that its readings resolve to.

public enum InferenceSource: String, Sendable, Codable {
    case onDevice = "ON_DEVICE", inCloud = "IN_CLOUD", teacher = "TEACHER", recorded = "RECORDED"
}

public enum ReadingKind: String, Sendable, Codable {
    case perBox = "per_box", boxesView = "boxes_view", arbiter, teacher
}

/// Who read and on which image. The model goes apart, in `Reading.model`.
public enum ReaderRole: String, Sendable, Codable, CaseIterable {
    case nanoPerBox = "nano:per_box", nanoBoxesView = "nano:boxes_view", cloudBoxesView = "cloud:boxes_view"
    case cloudBoxesViewReversed = "cloud:boxes_view_reversed", cloudArbiter = "cloud:arbiter", teacher
}

/// The `model` of every reading of a `nano:` role.
public let onDeviceModel = "gemini-nano"
/// The `model` of every teacher reading.
public let teacherModel = "teacher"

public struct Reading: Equatable, Sendable {
    public var readerId: ReaderRole
    /// Follows from the role: see `parseReading`.
    public var kind: ReadingKind
    public var source: InferenceSource
    /// `onDeviceModel`, the cloud model that was asked, or `teacherModel`.
    public var model: String
    public var raw: String
    /// The web's `mark: "illegible"`. Only a teacher reading's mark counts.
    public var illegible: Bool
    public var ms: Double?
    /// Epoch milliseconds.
    public var at: Double

    public init(
        readerId: ReaderRole, kind: ReadingKind, source: InferenceSource, model: String, raw: String,
        illegible: Bool = false, ms: Double? = nil, at: Double
    ) {
        self.readerId = readerId
        self.kind = kind
        self.source = source
        self.model = model
        self.raw = raw
        self.illegible = illegible
        self.ms = ms
        self.at = at
    }
}

public enum BoxStatus: String, Sendable {
    case pending, accepted, blank, disputed, arbitrated, needsReview = "needs_review", reviewed
}

/// Why a box was not accepted on its own. `improper_fraction`: an improper fraction without a whole part, like 81/2.
public enum BoxReason: String, Sendable {
    case disagree, arbiterUnconfirmed = "arbiter_unconfirmed", wordLocal = "word_local", cropFlagged = "crop_flagged"
    case sameModel = "same_model", retriesExhausted = "retries_exhausted", improperFraction = "improper_fraction"
}

public enum ResolvedBy: String, Sendable {
    case consensus, arbiter, teacher
}

public struct BoxState: Equatable, Sendable {
    public var status: BoxStatus
    /// Canonical, except a teacher's text that does not normalize, kept as written. nil when blank, illegible or
    /// unresolved.
    public var value: String?
    public var blank: Bool
    public var illegible: Bool
    /// Distinct canonical values to show the teacher.
    public var candidates: [String]
    public var resolvedBy: ResolvedBy?
    /// nil in accepted, blank, arbitrated and reviewed, and in pending for lack of readings.
    public var reason: BoxReason?

    public init(
        status: BoxStatus, value: String? = nil, blank: Bool = false, illegible: Bool = false,
        candidates: [String] = [], resolvedBy: ResolvedBy? = nil, reason: BoxReason? = nil
    ) {
        self.status = status
        self.value = value
        self.blank = blank
        self.illegible = illegible
        self.candidates = candidates
        self.resolvedBy = resolvedBy
        self.reason = reason
    }
}

public struct ConsensusPolicy: Equatable, Sendable {
    public var arbiterAutoAccept: Bool

    public init(arbiterAutoAccept: Bool) {
        self.arbiterAutoAccept = arbiterAutoAccept
    }
}

/// What `resolveBox` knows about the box besides its readings.
public struct BoxContext: Equatable, Sendable {
    /// The crop shows a printed border.
    public var cropFlagged: Bool
    /// No retries are left to complete the readings.
    public var retriesExhausted: Bool

    public init(cropFlagged: Bool, retriesExhausted: Bool) {
        self.cropFlagged = cropFlagged
        self.retriesExhausted = retriesExhausted
    }

    /// The default context.
    public static let none = BoxContext(cropFlagged: false, retriesExhausted: false)
}
