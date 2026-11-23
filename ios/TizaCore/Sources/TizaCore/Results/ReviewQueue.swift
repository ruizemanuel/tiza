import Foundation

// Port of web/src/app/review/reviewQueue.ts and of the batch of web/src/app/review/saveTeacherReading.ts: the one-tap
// review (spec §6.5), which boxes reach the teacher and the reading each answer saves. The `review` cases of web.json
// are the contract.

/// A slip as the review sees it, with the types and states of its boxes in order: box i is question i + 1.
public struct ReviewSlip: Sendable {
    public var id: String
    public var captureId: String
    public var seat: Int
    public var types: [AnswerType]
    public var states: [BoxState]

    public init(id: String, captureId: String, seat: Int, types: [AnswerType], states: [BoxState]) {
        self.id = id
        self.captureId = captureId
        self.seat = seat
        self.types = types
        self.states = states
    }
}

/// A slip of the ticket, seen for review.
public func toReviewSlip(_ slip: TicketSlip) -> ReviewSlip {
    ReviewSlip(id: slip.id, captureId: slip.doc.captureId, seat: slip.doc.seat, types: slip.types, states: slip.states)
}

/// A box to review: the question is the box number (from 1).
public struct ReviewItem: Sendable {
    public var slipId: String
    /// The current capture: the teacher's reading is tied to it.
    public var captureId: String
    public var seat: Int
    public var question: Int
    public var type: AnswerType
    public var state: BoxState
    /// The JPEG of the box; nil if the images are gone (the retention deleted them), are of another capture or lack
    /// this box.
    public var crop: Data?

    public init(
        slipId: String, captureId: String, seat: Int, question: Int, type: AnswerType, state: BoxState, crop: Data?
    ) {
        self.slipId = slipId
        self.captureId = captureId
        self.seat = seat
        self.question = question
        self.type = type
        self.state = state
        self.crop = crop
    }

    /// The web's reviewItemKey: the slip, its capture and the question.
    public var key: String { "\(slipId)/\(captureId)/\(question)" }
}

/// The box of question `question` (from 1), with its crop only if the images are of the current capture and have it.
/// nil if the slip has no such box.
public func reviewItem(_ slip: ReviewSlip, question: Int, images: [String: SlipImagesDoc]) -> ReviewItem? {
    let i = question - 1
    guard slip.types.indices.contains(i), slip.states.indices.contains(i) else { return nil }
    let doc = images[slip.id].flatMap { codeUnitEqual($0.captureId, slip.captureId) ? $0 : nil }
    let crop = doc.flatMap { $0.boxes.indices.contains(i) ? $0.boxes[i] : nil }
    return ReviewItem(
        slipId: slip.id, captureId: slip.captureId, seat: slip.seat, question: question, type: slip.types[i],
        state: slip.states[i], crop: crop)
}

/// The boxes to review, by question in number order and, within a question, by seat. The `disputed` and the
/// `needs_review` go in. A `pending` (also the same-model pair that still has retries) goes in only with
/// `includePending`, the manual entry: otherwise it waits for its readings, and once its retries run out resolveBox
/// sends it to `needs_review`. A question with nothing to review does not appear.
public func reviewQueue(_ slips: [ReviewSlip], images: [String: SlipImagesDoc], includePending: Bool = false)
    -> [(question: Int, items: [ReviewItem])]
{
    var items: [ReviewItem] = []
    for slip in slips {
        for (i, state) in slip.states.enumerated() {
            let open = state.status == .disputed || state.status == .needsReview
                || (includePending && state.status == .pending)
            if open, let item = reviewItem(slip, question: i + 1, images: images) { items.append(item) }
        }
    }
    // The web's sort is stable: equal question and seat keep their order.
    let sorted = items.enumerated().sorted { a, b in
        if a.element.question != b.element.question { return a.element.question < b.element.question }
        if a.element.seat != b.element.seat { return a.element.seat < b.element.seat }
        return a.offset < b.offset
    }.map(\.element)
    var byQuestion: [(question: Int, items: [ReviewItem])] = []
    for item in sorted {
        if byQuestion.last?.question == item.question {
            byQuestion[byQuestion.count - 1].items.append(item)
        } else {
            byQuestion.append((question: item.question, items: [item]))
        }
    }
    return byQuestion
}

/// The teacher's reading: the teacher's role, model and source and the text as it is (resolveBox normalizes it, and
/// keeps it as written if it is not of the type). "Illegible" carries the mark; "Blank" is the empty text. `now` in
/// whole epoch milliseconds.
public func teacherReading(raw: String, illegible: Bool, now: Double) -> Reading {
    Reading(readerId: .teacher, kind: .teacher, source: .teacher, model: teacherModel, raw: raw, illegible: illegible, at: now)
}

/// The teacher's answer for a box, of the review and of the evidence grid (plan D13): a new batch with one teacher
/// reading of that box, tied to the slip's current capture and to this device.
public func teacherBatch(
    ticketId: String, _ item: ReviewItem, deviceId: String, raw: String, illegible: Bool, now: Double
) -> ReadingBatchDoc {
    ReadingBatchDoc(
        ticketId: ticketId, seat: item.seat, captureId: item.captureId, deviceId: deviceId,
        readings: [BoxReading(reading: teacherReading(raw: raw, illegible: illegible, now: now), box: item.question)])
}

/// Whether the text of "Other…" is an answer of the type (or blank), with what is left after normalizing.
public func checkOther(_ type: AnswerType, _ text: String) -> (valid: Bool, normalized: Normalized) {
    let normalized = normalizeAnswer(type, text)
    if case .invalid = normalized { return (false, normalized) }
    return (true, normalized)
}
