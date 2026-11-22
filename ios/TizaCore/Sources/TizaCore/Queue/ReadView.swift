import Foundation

// Port of readView in web/src/ai/readSlip.ts and of web/src/reading/slipToRead.ts, for the cloud roles only: on the
// iPhone the cloud recipe is the only one (plan D5).

/// A slip's saved images, ready to read.
public struct SlipToRead: Sendable {
    /// `n` from 1, left to right.
    public var boxes: [(n: Int, type: AnswerType, jpeg: Data)]
    /// The boxes in order 1…n.
    public var boxesView: Data
    /// The same boxes in order n…1.
    public var boxesViewReversed: Data
    public var language: ClassLanguage

    public init(
        boxes: [(n: Int, type: AnswerType, jpeg: Data)], boxesView: Data, boxesViewReversed: Data,
        language: ClassLanguage
    ) {
        self.boxes = boxes
        self.boxesView = boxesView
        self.boxesViewReversed = boxesViewReversed
        self.language = language
    }
}

/// A call of a role that left no readings. `model` is the one asked for; `ms` is the runner's and `at`, `now()`: they
/// tell a deadline from an immediate refusal. `error` is what the client threw, for `isNetworkFailure`.
public struct ReaderFailure: Sendable {
    public var readerId: ReaderRole
    public var model: String
    /// A TaskFailure's raw value.
    public var failure: String
    public var detail: String
    public var ms: Double
    public var at: Double
    public var error: (any Error)?

    public init(
        readerId: ReaderRole, model: String, failure: String, detail: String, ms: Double, at: Double, error: (any Error)?
    ) {
        self.readerId = readerId
        self.model = model
        self.failure = failure
        self.detail = detail
        self.ms = ms
        self.at = at
        self.error = error
    }
}

/// What a role left on a slip: at most one reading per box (by its n) and its failures.
public struct RoleRun: Sendable {
    public var readings: [Int: Reading]
    public var failures: [ReaderFailure]

    public init(readings: [Int: Reading], failures: [ReaderFailure]) {
        self.readings = readings
        self.failures = failures
    }
}

/// Why the numbering of a view's answer is no good, or nil if every `box` is in 1…n and none repeats. The reason
/// carries the whole answer, so a refused view leaves what it read in the log.
private func numberingProblem(_ answers: [(box: Int, text: String)], _ n: Int) -> String? {
    let raw = "[" + answers.map { "{\"box\":\($0.box),\"text\":\(jsonStringLiteral($0.text))}" }.joined(separator: ",") + "]"
    var seen: Set<Int> = []
    for (box, _) in answers {
        if box < 1 || box > n { return "box \(box) outside 1..\(n): \(raw)" }
        if !seen.insert(box).inserted { return "box \(box) repeated: \(raw)" }
    }
    return nil
}

/// The reading role of the model call running in this task, for the app's call log (the client sees only the
/// `ModelCall`). `readView` sets it around its call; nil outside one.
public enum ReadingCallContext {
    @TaskLocal public static var role: ReaderRole?
}

/// A view read by a cloud role, with `model`. `cloud:boxes_view_reversed` reads `boxesViewReversed`, with the boxes in
/// order n…1; `cloud:boxes_view` reads `boxesView`.
///
/// The answer's entry `box: k` is the k-th box of the image, left to right. The runner already checked its shape. If
/// an entry has a `box` outside 1…n or repeated, the whole answer is a `bad_json` failure and the role leaves no
/// reading from the call: a shifted numbering invalidates every entry, not only the one too many. A box without an
/// entry stays without a reading of this role. Any other role is not a view of the cloud: no call, a
/// `route_not_allowed` failure (the engine never asks for one).
public func readView(
    _ client: any ModelClient, role: ReaderRole, slip: SlipToRead, model: String, now: @Sendable () -> Double
) async -> RoleRun {
    let reversed = role == .cloudBoxesViewReversed
    guard reversed || role == .cloudBoxesView else {
        assertionFailure("readView reads only the cloud views, not \(role.rawValue)")
        let failure = ReaderFailure(
            readerId: role, model: model, failure: TaskFailure.routeNotAllowed.rawValue,
            detail: "readView reads only the cloud views, not \(role.rawValue)", ms: 0, at: now(), error: nil)
        return RoleRun(readings: [:], failures: [failure])
    }
    let ordered = reversed ? Array(slip.boxes.reversed()) : slip.boxes
    let input = ReadBoxesViewInput(
        boxes: ordered.enumerated().map { (n: $0.offset + 1, type: $0.element.type) }, language: slip.language)
    let image = reversed ? slip.boxesViewReversed : slip.boxesView
    let result = await ReadingCallContext.$role.withValue(role) {
        await runCloud(ReadBoxesViewTask.self, client, input, model: model, image: image)
    }
    switch result {
    case .failure(let e):
        let failure = ReaderFailure(
            readerId: role, model: model, failure: e.failure.rawValue, detail: e.detail, ms: e.ms, at: now(),
            error: e.underlying)
        return RoleRun(readings: [:], failures: [failure])
    case .success(let r):
        let at = now()
        if let problem = numberingProblem(r.output.answers, ordered.count) {
            let failure = ReaderFailure(
                readerId: role, model: model, failure: TaskFailure.badJson.rawValue, detail: problem, ms: r.ms, at: at,
                error: nil)
            return RoleRun(readings: [:], failures: [failure])
        }
        var readings: [Int: Reading] = [:]
        for entry in r.output.answers {
            readings[ordered[entry.box - 1].n] = Reading(
                readerId: role, kind: .boxesView, source: r.source, model: r.model, raw: entry.text, ms: r.ms, at: at)
        }
        return RoleRun(readings: readings, failures: [])
    }
}

/// The slip has a different number of box images than the ticket has questions.
struct BoxImagesMismatch: Error, CustomStringConvertible {
    let images: Int
    let types: Int
    var description: String { "the slip has \(images) box images and the ticket \(types) questions" }
}

/// A slip's saved images, ready to read: box i (from 1) with the type `types[i − 1]`. Throws if there is not one
/// image per type.
func slipToRead(_ images: SlipImagesDoc, types: [AnswerType], language: ClassLanguage) throws -> SlipToRead {
    guard images.boxes.count == types.count else { throw BoxImagesMismatch(images: images.boxes.count, types: types.count) }
    return SlipToRead(
        boxes: zip(types, images.boxes).enumerated().map { (n: $0.offset + 1, type: $0.element.0, jpeg: $0.element.1) },
        boxesView: images.boxesView, boxesViewReversed: images.boxesViewReversed, language: language)
}
