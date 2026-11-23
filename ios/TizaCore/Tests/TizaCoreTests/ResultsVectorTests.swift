import Foundation
import Testing
@testable import TizaCore

// The review and the results against the `review` and `results` sections of web.json, which
// web/test/swiftVectors.test.ts generates from the web's functions (Task 1); then what has no vector: the results are
// built from the current capture's readings only (web/test/useTicketData.test.ts), the manual entry takes the pending
// boxes, a teacher's answer is one batch of one teacher reading (plan D13), the rows of a question, the answers the
// computer can still classify (plan D14, ruling R14b), a new error confirmed into the ticket (ruling R14a,
// web/test/codec.test.ts), the updates the repository writes, and documents that fall short (ruling R7b). Every
// failure names its case, and every section has a floor on its case count.

private struct VectorShapeError: Error, CustomStringConvertible {
    let description: String
}

private func webSection(_ path: String...) throws -> [[String: Any]] {
    // JSONSerialization, not JSONDecoder: numbers arrive as NSNumber, the way Firestore hands them over.
    var node: Any = try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL("web")))
    for key in path {
        guard let object = node as? [String: Any], let next = object[key] else {
            throw VectorShapeError(description: "web.json has no \(path.joined(separator: "."))")
        }
        node = next
    }
    guard let cases = node as? [[String: Any]] else {
        throw VectorShapeError(description: "\(path.joined(separator: ".")) is not a list of cases")
    }
    return cases
}

private func name(_ c: [String: Any]) -> String {
    c["name"] as? String ?? "(unnamed)"
}

private func boxState(_ json: Any?, _ name: String) throws -> BoxState {
    let s = try #require(json as? [String: Any], "\(name): state")
    return BoxState(
        status: try #require(BoxStatus(rawValue: s["status"] as? String ?? ""), "\(name): status"),
        value: s["value"] as? String, blank: try #require(s["blank"] as? Bool, "\(name): blank"),
        illegible: try #require(s["illegible"] as? Bool, "\(name): illegible"),
        candidates: try #require(s["candidates"] as? [String], "\(name): candidates"),
        resolvedBy: (s["resolvedBy"] as? String).flatMap(ResolvedBy.init(rawValue:)),
        reason: (s["reason"] as? String).flatMap(BoxReason.init(rawValue:)))
}

private func answerType(_ json: Any?, _ name: String) throws -> AnswerType {
    let raw = try #require(json as? String, "\(name): type")
    return try #require(AnswerType(rawValue: raw), "\(name): \(raw)")
}

private func reviewSlip(_ json: Any?, _ name: String) throws -> ReviewSlip {
    let s = try #require(json as? [String: Any], "\(name): slip")
    let types = try #require(s["types"] as? [Any], "\(name): types")
    let states = try #require(s["states"] as? [Any], "\(name): states")
    return ReviewSlip(
        id: try #require(s["id"] as? String, "\(name): id"),
        captureId: try #require(s["captureId"] as? String, "\(name): captureId"),
        seat: try #require(s["seat"] as? Int, "\(name): seat"), types: try types.map { try answerType($0, name) },
        states: try states.map { try boxState($0, name) })
}

/// `images`, as the vectors write them: `[slipId, doc]` pairs, with the bytes as hex.
private func images(_ json: Any?, _ name: String) throws -> [String: SlipImagesDoc] {
    let pairs = try #require(json as? [[Any]], "\(name): images")
    var out: [String: SlipImagesDoc] = [:]
    for pair in pairs {
        let id = try #require(pair.first as? String, "\(name): an image id")
        let d = try #require(pair.last as? [String: Any], "\(name): an image doc")
        out[id] = SlipImagesDoc(
            ticketId: try #require(d["ticketId"] as? String, "\(name): ticketId"),
            seat: try #require(d["seat"] as? Int, "\(name): seat"),
            captureId: try #require(d["captureId"] as? String, "\(name): captureId"),
            boxesView: try dataFromHex(try #require(d["boxesViewHex"] as? String, "\(name): boxesViewHex")),
            boxesViewReversed: try dataFromHex(
                try #require(d["boxesViewReversedHex"] as? String, "\(name): boxesViewReversedHex")),
            boxes: try #require(d["boxesHex"] as? [String], "\(name): boxesHex").map(dataFromHex),
            deleteAfter: (d["deleteAfter"] as? NSNumber)?.doubleValue)
    }
    return out
}

private func expectedItem(_ json: Any?, _ name: String) throws -> ReviewItem {
    let i = try #require(json as? [String: Any], "\(name): item")
    return ReviewItem(
        slipId: try #require(i["slipId"] as? String, "\(name): slipId"),
        captureId: try #require(i["captureId"] as? String, "\(name): captureId"),
        seat: try #require(i["seat"] as? Int, "\(name): seat"),
        question: try #require(i["question"] as? Int, "\(name): question"), type: try answerType(i["type"], name),
        state: try boxState(i["state"], name), crop: try (i["cropHex"] as? String).map(dataFromHex))
}

// MARK: - Summaries: two values are equal only if their lines are (strings by their scalars, as the web's ===).

private func summary(_ s: BoxState) -> String {
    "\(s.status.rawValue) value=\(escapedScalars(s.value)) blank=\(s.blank) illegible=\(s.illegible) "
        + "candidates=[\(s.candidates.map(escapedScalars).joined(separator: ", "))] "
        + "resolvedBy=\(s.resolvedBy?.rawValue ?? "null") reason=\(s.reason?.rawValue ?? "null")"
}

private func summary(_ i: ReviewItem) -> String {
    "\(escapedScalars(i.slipId)) seat=\(i.seat) \(escapedScalars(i.captureId)) q\(i.question) \(i.type.rawValue) "
        + "{\(summary(i.state))} crop=\(i.crop.map(hexString) ?? "null")"
}

private func summary(_ queue: [(question: Int, items: [ReviewItem])]) -> [String] {
    queue.map { "\($0.question): " + $0.items.map(summary).joined(separator: " | ") }
}

private func summary(_ r: Reading) -> String {
    "\(r.readerId.rawValue) \(r.kind.rawValue) \(r.source.rawValue) \(escapedScalars(r.model)) raw=\(escapedScalars(r.raw)) "
        + "illegible=\(r.illegible) ms=\(r.ms.map { "\($0)" } ?? "none") at=\(r.at)"
}

private func summary(_ n: Normalized) -> String {
    switch n {
    case .blank: "blank"
    case .value(let canonical): "value \(escapedScalars(canonical))"
    case .invalid(let raw): "invalid \(escapedScalars(raw))"
    }
}

private func normalized(_ json: Any?, _ name: String) throws -> Normalized {
    let n = try #require(json as? [String: Any], "\(name): normalized")
    switch n["kind"] as? String {
    case "blank": return .blank
    case "value": return .value(try #require(n["canonical"] as? String, "\(name): canonical"))
    case "invalid": return .invalid(try #require(n["raw"] as? String, "\(name): raw"))
    default: throw VectorShapeError(description: "\(name): a normalized kind it does not know")
    }
}

private func summary(_ rows: [ResultRow]) -> [String] {
    rows.map { row in
        let suggested = row.suggested.keys.sorted().map { "\($0)→\(escapedScalars(row.suggested[$0]?.answer))" }
        return "\(escapedScalars(row.key)) seats=\(row.seats) answers=[\(row.answers.map(escapedScalars).joined(separator: ", "))] "
            + "suggested=[\(suggested.joined(separator: ", "))]"
    }
}

// MARK: - Documents of a ticket (the ones of web/test/useTicketData.test.ts)

private let ticketId = "TCKT0001"
private let policy = ConsensusPolicy(arbiterAutoAccept: false)
private let M31 = "gemini-3.1-flash-lite"
private let M35 = "gemini-3.5-flash-lite"

private func ticket(overrides: [Int: GroupKey] = [:]) -> TicketDoc {
    TicketDoc(
        content: TicketContent(
            topic: "Fracciones", grade: "5", language: .es,
            questions: [
                Question(n: 1, prompt: "1/2 + 1/3", type: .fraction, key: "5/6", acceptEquivalentFractions: false),
                Question(n: 2, prompt: "3 × 4", type: .integer, key: "12", acceptEquivalentFractions: false),
                Question(n: 3, prompt: "Mayor: A) 1/2 B) 1/3", type: .choice, key: "A", acceptEquivalentFractions: false),
                Question(n: 4, prompt: "10 − 4", type: .integer, key: "6", acceptEquivalentFractions: false),
            ],
            misconceptions: [
                Misconception(id: "m1", name: "Suma numeradores y denominadores", explanation: "e1", hint: "h1"),
                Misconception(id: "m2", name: "Busca un denominador común sin convertir", explanation: "e2", hint: "h2"),
            ],
            errorMap: [ErrorMapEntry(question: 1, answer: "2/5", misconceptionId: "m1")]),
        classId: "c1", status: .approved, layoutId: SlipLayout.t1.id, createdAt: 1, approvedAt: 2, generatedBy: nil,
        groupOverrides: overrides, demo: false)
}

private func slip(_ seat: Int, captureId: String? = nil, exhaustedBoxes: [Int] = []) -> (id: String, doc: SlipDoc) {
    let capture = captureId ?? "cap-\(seat)"
    let doc = SlipDoc(
        ticketId: ticketId, seat: seat, captureId: capture, capturedAt: Double(seat), capturedBy: "dev-a", boxCount: 4,
        refined: true, cropFlags: [false, false, false, false], boxFit: [.box, .box, .box, .box], sample: false,
        claim: nil, attempts: SlipAttempts(captureId: capture, log: [:], exhaustedBoxes: exhaustedBoxes),
        cloudRearm: nil)
    return (id: "\(ticketId)-\(seat)", doc: doc)
}

private func view(_ box: Int, _ raw: String) -> BoxReading {
    BoxReading(
        reading: Reading(readerId: .cloudBoxesView, kind: .boxesView, source: .inCloud, model: M35, raw: raw, at: Double(10 + box)),
        box: box)
}

private func reversed(_ box: Int, _ raw: String) -> BoxReading {
    BoxReading(
        reading: Reading(
            readerId: .cloudBoxesViewReversed, kind: .boxesView, source: .inCloud, model: M31, raw: raw,
            at: Double(20 + box)),
        box: box)
}

/// The two cloud readings of each box of the capture; a nil second leaves that box with its first reading alone.
private func batches(_ seat: Int, captureId: String? = nil, _ raws: [(String, String?)]) -> [ReadingBatchDoc] {
    let capture = captureId ?? "cap-\(seat)"
    let first = raws.enumerated().map { view($0.offset + 1, $0.element.0) }
    let second = raws.enumerated().compactMap { i, raw in raw.1.map { reversed(i + 1, $0) } }
    return [
        ReadingBatchDoc(ticketId: ticketId, seat: seat, captureId: capture, deviceId: "dev-a", readings: first),
        ReadingBatchDoc(ticketId: ticketId, seat: seat, captureId: capture, deviceId: "dev-a", readings: second),
    ]
}

/// Both readings agree on every box.
private func agreed(_ raws: [String]) -> [(String, String?)] {
    raws.map { ($0, $0) }
}

private func suggestion(_ answer: String, _ misconceptionId: String?, _ status: SuggestionStatus, question: Int = 1)
    -> (id: String, doc: SuggestionDoc)
{
    let doc = SuggestionDoc(
        ticketId: ticketId, question: question, answer: answer, misconceptionId: misconceptionId,
        newMisconception: misconceptionId == nil ? NewMisconception(name: "Otro error", explanation: "e", hint: "h") : nil,
        status: status, source: .inCloud, model: M35)
    return (id: "s-\(answer)", doc: doc)
}

private func results(
    _ slips: [(id: String, doc: SlipDoc)], _ batches: [ReadingBatchDoc], seatCount: Int = 3,
    suggestions: [(id: String, doc: SuggestionDoc)] = [], overrides: [Int: GroupKey] = [:]
) -> TicketResults {
    buildTicketResults(
        ticket: ticket(overrides: overrides), seatCount: seatCount, slips: slips, batches: batches,
        suggestions: suggestions, policy: policy)
}

@Suite struct ResultsVectorTests {
    // MARK: - review

    @Test func reviewQueueMatchesWeb() throws {
        let cases = try webSection("review", "reviewQueue")
        #expect(cases.count >= 6)
        for c in cases {
            let n = name(c)
            let slips = try #require(c["slips"] as? [Any], "\(n): slips").map { try reviewSlip($0, n) }
            let includePending = try #require(c["includePending"] as? Bool, "\(n): includePending")
            let expected = try #require(c["expect"] as? [[Any]], "\(n): expect").map { pair in
                (
                    question: try #require(pair.first as? Int, "\(n): a question"),
                    items: try #require(pair.last as? [Any], "\(n): items").map { try expectedItem($0, n) }
                )
            }
            let got = reviewQueue(slips, images: try images(c["images"], n), includePending: includePending)
            #expect(summary(got) == summary(expected), "\(n)")
        }
    }

    @Test func teacherReadingMatchesWeb() throws {
        let cases = try webSection("review", "teacherReading")
        #expect(cases.count >= 3)
        for c in cases {
            let n = name(c)
            let raw = try #require(c["raw"] as? String, "\(n): raw")
            let illegible = (c["mark"] as? String) == "illegible"
            let now = try #require(c["now"] as? NSNumber, "\(n): now").doubleValue
            let expect = try #require(c["expect"] as? [String: Any], "\(n): expect")
            let got = teacherReading(raw: raw, illegible: illegible, now: now)
            #expect(summary(got) == summary(try #require(parseReading(expect), "\(n): the expected reading parses")), "\(n)")
            // Written as the web writes it: the same fields, `mark` only when illegible, plus the box.
            let written = BoxReading(reading: got, box: 1).data()
            #expect(Set(written.keys) == Set(expect.keys).union(["box"]), "\(n): the written fields")
        }
    }

    @Test func checkOtherMatchesWeb() throws {
        let cases = try webSection("review", "checkOther")
        #expect(cases.count >= 4)
        for c in cases {
            let n = name(c)
            let e = try #require(c["expect"] as? [String: Any], "\(n): expect")
            let got = checkOther(try answerType(c["type"], n), try #require(c["text"] as? String, "\(n): text"))
            #expect(got.valid == (try #require(e["valid"] as? Bool, "\(n): valid")), "\(n)")
            #expect(summary(got.normalized) == summary(try normalized(e["normalized"], n)), "\(n)")
        }
    }

    // MARK: - results

    @Test func transparencyCountsMatchesWeb() throws {
        let cases = try webSection("results", "transparencyCounts")
        #expect(cases.count >= 2)
        for c in cases {
            let n = name(c)
            let states = try #require(c["states"] as? [Any], "\(n): states").map { try boxState($0, n) }
            let batches = try #require(c["batches"] as? [[String: Any]], "\(n): batches").map { data in
                let parsed = try #require(parseReadingBatch(data), "\(n): a batch that does not parse")
                #expect(parsed.dropped == 0, "\(n): a batch dropped readings")
                return parsed.batch
            }
            let logs = try #require(c["logs"] as? [[String: Any]], "\(n): logs").map { log in
                try log.mapValues { value -> RoleAttempts in
                    let e = try #require(value as? [String: Any], "\(n): an attempts entry")
                    return RoleAttempts(
                        count: try #require(e["count"] as? Int, "\(n): count"),
                        failures: try #require(e["failures"] as? Int, "\(n): failures"),
                        nextAt: try #require(e["nextAt"] as? NSNumber, "\(n): nextAt").doubleValue,
                        exhausted: try #require(e["exhausted"] as? Bool, "\(n): exhausted"),
                        lastFailure: e["lastFailure"] as? String,
                        models: try #require(e["models"] as? [String], "\(n): models"))
                }
            }
            let e = try #require(c["expect"] as? [String: Any], "\(n): expect")
            let calls = try #require(e["calls"] as? [String: Int], "\(n): calls")
            let expected = TransparencyCounts(
                consensus: try #require(e["consensus"] as? Int, "\(n): consensus"),
                arbitrated: try #require(e["arbitrated"] as? Int, "\(n): arbitrated"),
                reviewed: try #require(e["reviewed"] as? Int, "\(n): reviewed"),
                pending: try #require(e["pending"] as? Int, "\(n): pending"),
                toReview: try #require(e["toReview"] as? Int, "\(n): toReview"),
                calls: CallCounts(
                    onDevice: try #require(calls["ON_DEVICE"], "\(n): ON_DEVICE"),
                    inCloud: try #require(calls["IN_CLOUD"], "\(n): IN_CLOUD"),
                    recorded: try #require(calls["RECORDED"], "\(n): RECORDED"),
                    failed: try #require(calls["failed"], "\(n): failed")))
            #expect(transparencyCounts(states, batches: batches, logs: logs) == expected, "\(n)")
        }
    }

    // MARK: - Without vectors

    /// A new capture of a seat replaces the old one: the old capture's readings neither count nor dispute the new.
    @Test func buildTicketResultsUsesCurrentCaptureOnly() {
        let old = batches(1, captureId: "cap-1", agreed(["2/5", "7", "B", "9"]))
        let current = batches(1, captureId: "cap-1b", agreed(["5/6", "12", "A", "6"]))
        let data = results([slip(1, captureId: "cap-1b"), slip(2)], old + current + batches(2, agreed(["2/5", "12", "A", "6"])))

        #expect(data.slips.map(\.readings.count) == [8, 8], "only the current capture's readings")
        #expect(data.slips[0].states.map(\.status) == [.accepted, .accepted, .accepted, .accepted])
        #expect(data.slips[0].states.map(\.value) == ["5/6", "12", "A", "6"])
        #expect(data.diagnosis.questions[0].correct == [1])
        #expect(data.diagnosis.questions[0].misconceptions[0].seats == [2], "seat 1's old 2/5 does not count")
        #expect(data.diagnosis.groupOf[1] == .ready)

        // Before any reading of the new capture, the old readings still do not count: the boxes wait.
        let waiting = results([slip(1, captureId: "cap-1b")], old)
        #expect(waiting.slips[0].readings.isEmpty)
        #expect(waiting.slips[0].states.allSatisfy { $0.status == .pending })
        #expect(waiting.diagnosis.questions.allSatisfy { $0.unresolved == [1] })
        #expect(waiting.diagnosis.groupOf[1] == .toReview)
    }

    @Test func buildTicketResultsTakesSeatsOverridesAndSuggestions() {
        let docs = batches(1, [("2/5", "2/5"), ("12", nil), ("A", "A"), ("6", "6")])
            + batches(2, agreed(["7/12", "12", "A", "6"]))
        let base = results([slip(1, exhaustedBoxes: [2]), slip(2)], docs)
        // The saved log says the second reading of box 2 will not come: to review, not pending.
        #expect(base.slips[0].states[1].status == .needsReview)
        #expect(base.slips[0].states[1].reason == .retriesExhausted)
        #expect(base.diagnosis.submitted == [1, 2])
        #expect(base.diagnosis.missing == [3])
        #expect(base.diagnosis.questions[0].unclassified == [UnclassifiedAnswer(answer: "7/12", seats: [2])])

        let moved = results([slip(1, exhaustedBoxes: [2]), slip(2)], docs, overrides: [2: .ready])
        #expect(moved.diagnosis.groupOf == [1: .toReview, 2: .ready, 3: .notSubmitted])

        let rejected = results([slip(1, exhaustedBoxes: [2]), slip(2)], docs, suggestions: [suggestion("7/12", "m2", .rejected)])
        #expect(rejected.diagnosis == base.diagnosis, "a rejected suggestion changes nothing")
        let fresh = results([slip(1, exhaustedBoxes: [2]), slip(2)], docs, suggestions: [suggestion("7/12", nil, .suggested)])
        #expect(fresh.diagnosis == base.diagnosis, "nor one of a new error")
        let confirmed = results([slip(1, exhaustedBoxes: [2]), slip(2)], docs, suggestions: [suggestion("7/12", "m2", .confirmed)])
        #expect(confirmed.diagnosis.questions[0].misconceptions[1] == MisconceptionSeats(id: "m2", seats: [2], suggestedSeats: []))
        let suggested = results([slip(1, exhaustedBoxes: [2]), slip(2)], docs, suggestions: [suggestion("7/12", "m2", .suggested)])
        #expect(suggested.diagnosis.questions[0].misconceptions[1] == MisconceptionSeats(id: "m2", seats: [], suggestedSeats: [2]))
        #expect(suggested.diagnosis.groupOf[2] == .misconception("m2"))
        #expect(suggested.suggestions.map(\.id) == ["s-7/12"])
    }

    /// "Enter the answers by hand": the boxes still waiting for a reading go in, the settled ones do not.
    @Test func manualEntryIncludesPendingBoxes() {
        let docs = batches(2, [("5/6", "5/6"), ("12", nil), ("A", "A"), ("6", "6")])
        let data = results([slip(1), slip(2)], docs)
        let slips = data.slips.map(toReviewSlip)

        #expect(reviewQueue(slips, images: [:]).isEmpty, "the review waits for the readings")
        let manual = reviewQueue(slips, images: [:], includePending: true)
        #expect(manual.map(\.question) == [1, 2, 3, 4])
        #expect(manual.map { $0.items.map(\.seat) } == [[1], [1, 2], [1], [1]])
        let items = manual.flatMap(\.items)
        #expect(items.allSatisfy { $0.state.status == .pending && $0.state.candidates.isEmpty })
        #expect(items.allSatisfy { $0.crop == nil })
        #expect(items.map(\.captureId) == ["cap-1", "cap-1", "cap-2", "cap-1", "cap-1"])
    }

    /// D13: a teacher's answer is a batch of its own, with one teacher reading of that box of the current capture and
    /// this device's id; it settles the box as reviewed, and the box leaves the review.
    @Test func aTeacherAnswerIsABatchOfOneTeacherReading() throws {
        let docs = batches(1, [("2/6", "2/5"), ("12", "12"), ("A", "A"), ("6", "6")])
        let before = results([slip(1)], docs)
        let item = try #require(reviewQueue(before.slips.map(toReviewSlip), images: [:]).first?.items.first)
        #expect(item.state.status == .disputed)
        #expect(item.state.candidates == ["2/6", "2/5"])

        let batch = teacherBatch(ticketId: ticketId, item, deviceId: "iphone", raw: "2/5", illegible: false, now: 1_234)
        #expect(batch.ticketId == ticketId)
        #expect(batch.seat == 1)
        #expect(batch.captureId == "cap-1")
        #expect(batch.deviceId == "iphone")
        #expect(batch.readings.map(\.box) == [1])
        #expect(batch.readings.map { summary($0.reading) } == [summary(teacherReading(raw: "2/5", illegible: false, now: 1_234))])
        let parsed = try #require(parseReadingBatch(batch.data()))
        #expect(parsed.dropped == 0, "the batch holds up whole")

        let after = results([slip(1)], docs + [batch])
        #expect(summary(after.slips[0].states[0]) == summary(BoxState(status: .reviewed, value: "2/5", resolvedBy: .teacher)))
        #expect(after.diagnosis.questions[0].misconceptions[0].seats == [1])
        #expect(reviewQueue(after.slips.map(toReviewSlip), images: [:]).isEmpty)

        let illegible = teacherBatch(ticketId: ticketId, item, deviceId: "iphone", raw: "", illegible: true, now: 1_235)
        #expect(results([slip(1)], docs + [illegible]).slips[0].states[0].illegible)
    }

    /// The rows of a question, as the web's results: every error of the ticket, the unresolved split into "to review"
    /// and "waiting", and each suggested seat with the suggestion that put it there.
    @Test func resultRowsSplitTheUnresolvedAndCarryTheSuggestions() throws {
        let docs = batches(1, [("2/5", "2/5"), ("12", nil), ("A", "A"), ("6", "6")])
            + batches(2, agreed(["7/12", "12", "A", "6"]))
            + batches(4, agreed(["2/5", "13", "A", "6"]))
        let data = results(
            [slip(1, exhaustedBoxes: [2]), slip(2), slip(3), slip(4)], docs, seatCount: 4,
            suggestions: [suggestion("7/12", "m2", .suggested), suggestion("13", "m1", .rejected, question: 2)])
        let content = ticket().content

        #expect(
            summary(resultRows(content.questions[0], results: data)) == [
                "\"correct\" seats=[] answers=[] suggested=[]",
                "\"m:m1\" seats=[1, 4] answers=[\"2/5\"] suggested=[]",
                "\"m:m2\" seats=[2] answers=[\"7/12\"] suggested=[2→\"7/12\"]",
                "\"unclassified\" seats=[] answers=[] suggested=[]",
                "\"blank\" seats=[] answers=[] suggested=[]",
                "\"illegible\" seats=[] answers=[] suggested=[]",
                "\"unresolved\" seats=[] answers=[] suggested=[]",
                "\"waiting\" seats=[3] answers=[] suggested=[]",
            ])
        #expect(
            summary(resultRows(content.questions[1], results: data)) == [
                "\"correct\" seats=[2] answers=[] suggested=[]",
                "\"m:m1\" seats=[] answers=[] suggested=[]",
                "\"m:m2\" seats=[] answers=[] suggested=[]",
                "\"unclassified\" seats=[4] answers=[] suggested=[]",
                "\"blank\" seats=[] answers=[] suggested=[]",
                "\"illegible\" seats=[] answers=[] suggested=[]",
                "\"unresolved\" seats=[1] answers=[] suggested=[]",
                "\"waiting\" seats=[3] answers=[] suggested=[]",
            ])
        let rows = resultRows(content.questions[0], results: data)
        guard case .misconception(let id) = rows[2].kind else {
            Issue.record("the third row is not an error's")
            return
        }
        #expect(id == "m2")
    }

    /// D14: what the computer could still send to classify, as its buildClassifyInput: the unclassified answers that
    /// normalize to the type and have no suggestion in any state (equal with the question's equivalence).
    @Test func answersToClassifyLeaveOutTheSuggestedAndTheTeachersText() {
        func diagnosis(_ unclassified: [UnclassifiedAnswer]) -> Diagnosis {
            let first = QuestionDiagnosis(
                n: 1, correct: [], blank: [], illegible: [], unresolved: [], misconceptions: [], unclassified: unclassified)
            let rest = (2...4).map {
                QuestionDiagnosis(n: $0, correct: [], blank: [], illegible: [], unresolved: [], misconceptions: [], unclassified: [])
            }
            return Diagnosis(submitted: [1, 2, 3], missing: [], questions: [first] + rest, groups: [], groupOf: [:])
        }
        var equivalent = ticket().content
        equivalent.questions[0].acceptEquivalentFractions = true
        let open = diagnosis([
            UnclassifiedAnswer(answer: "1/5", seats: [3]), UnclassifiedAnswer(answer: "3 cm", seats: [1]),
            UnclassifiedAnswer(answer: "7/12", seats: [2]),
        ])

        #expect(answersToClassify(ticket().content, diagnosis: open, suggestions: [], names: []) == 2, "3 cm is a teacher's text")
        #expect(answersToClassify(ticket().content, diagnosis: open, suggestions: [suggestion("7/12", "m2", .rejected).doc], names: []) == 1)
        #expect(answersToClassify(ticket().content, diagnosis: open, suggestions: [suggestion("2/10", nil, .suggested).doc], names: []) == 2)
        #expect(answersToClassify(equivalent, diagnosis: open, suggestions: [suggestion("2/10", nil, .suggested).doc], names: []) == 1)
        #expect(answersToClassify(ticket().content, diagnosis: diagnosis([]), suggestions: [], names: []) == 0)
        #expect(
            answersToClassify(ticket().content, diagnosis: open, suggestions: [suggestion("7/12", "m2", .rejected, question: 2).doc], names: [])
                == 2, "a suggestion of another question")
    }

    /// R14b: as the web's withoutNames, an answer that contains a name of the roster opened on this iPhone does not
    /// count (the computer would not send it); without the roster, nothing is left out. The names never leave the phone.
    @Test func answersToClassifyLeaveOutTheAnswersWithANameOfTheRoster() {
        var content = ticket().content
        content.questions[3] = Question(n: 4, prompt: "Un número en letras", type: .word, key: "seis", acceptEquivalentFractions: false)
        let unclassified = [UnclassifiedAnswer(answer: "bruno", seats: [1]), UnclassifiedAnswer(answer: "siete", seats: [2])]
        let questions = (1...4).map {
            QuestionDiagnosis(
                n: $0, correct: [], blank: [], illegible: [], unresolved: [], misconceptions: [],
                unclassified: $0 == 4 ? unclassified : [])
        }
        let diagnosis = Diagnosis(submitted: [1, 2], missing: [], questions: questions, groups: [], groupOf: [:])

        #expect(answersToClassify(content, diagnosis: diagnosis, suggestions: [], names: []) == 2, "no roster: nothing left out")
        #expect(answersToClassify(content, diagnosis: diagnosis, suggestions: [], names: ["Bruno", "Ava M."]) == 1)
        #expect(answersToClassify(content, diagnosis: diagnosis, suggestions: [], names: ["Bru"]) == 2, "only a whole word")
        #expect(
            answersToClassify(content, diagnosis: diagnosis, suggestions: [suggestion("siete", nil, .rejected, question: 4).doc], names: ["Bruno"])
                == 0)
    }

    // MARK: - A new error confirmed into the ticket (ruling R14a; web/test/codec.test.ts, withNewMisconception)

    private static let fresh = NewMisconception(
        name: "Suma los denominadores", explanation: "Suma arriba y abajo.", hint: "Mirá el denominador.")

    private static func misconception(_ id: String) -> Misconception {
        Misconception(id: id, name: "n \(id)", explanation: "e", hint: "h")
    }

    @Test func withNewMisconceptionTakesTheLowestFreeIdAndAppends() throws {
        let first = try withNewMisconception([], Self.fresh)
        #expect(first.id == "m1")
        #expect(first.misconceptions == [Misconception(id: "m1", name: Self.fresh.name, explanation: Self.fresh.explanation, hint: Self.fresh.hint)])

        let gap = try withNewMisconception(["m1", "m3", "x"].map(Self.misconception), Self.fresh)
        #expect(gap.id == "m2", "the lowest free m<k>")
        #expect(gap.misconceptions.map(\.id) == ["m1", "m3", "x", "m2"], "at the end")

        #expect(try withNewMisconception(["frac-sum", "m01"].map(Self.misconception), Self.fresh).id == "m1", "other ids take no slot")
        #expect(try withNewMisconception((1...7).map { Self.misconception("m\($0)") }, Self.fresh).id == "m8")
    }

    @Test func withNewMisconceptionRefusesATicketAtTheCap() {
        #expect(maxMisconceptions == 8)
        let full = (1...8).map { Self.misconception("m\($0)") }
        #expect(throws: NewMisconceptionError.full) { try withNewMisconception(full, Self.fresh) }
        #expect(throws: NewMisconceptionError.full) { try withNewMisconception(full.map { Self.misconception("x" + $0.id) }, Self.fresh) }
    }

    /// The transaction's step: the ticket as the server has it, the id of the new error and only `misconceptions` to
    /// write, through the codecs.
    @Test func newMisconceptionUpdateReadsTheTicketAndWritesOnlyTheErrors() throws {
        let data = ticket(overrides: [3: .ready]).data()
        let added = try newMisconceptionUpdate(data, Self.fresh)
        #expect(added.id == "m3")
        #expect(Array(added.fields.keys) == ["misconceptions"])
        var merged = data
        merged.merge(added.fields) { _, new in new }
        let back = try #require(TicketDoc(data: merged))
        #expect(back.content.misconceptions.map(\.id) == ["m1", "m2", "m3"])
        #expect(back.content.misconceptions.last == Misconception(id: "m3", name: Self.fresh.name, explanation: Self.fresh.explanation, hint: Self.fresh.hint))
        #expect(back.groupOverrides == [3: .ready], "the rest of the ticket stays")

        #expect(throws: NewMisconceptionError.noTicket) { try newMisconceptionUpdate(nil, Self.fresh) }
        #expect(throws: NewMisconceptionError.noTicket) { try newMisconceptionUpdate(["topic": "x"], Self.fresh) }
        var full = ticket()
        full.content.misconceptions = (1...8).map { Self.misconception("m\($0)") }
        #expect(throws: NewMisconceptionError.full) { try newMisconceptionUpdate(full.data(), Self.fresh) }
    }

    @Test func theUpdatesOfTheRepositoryReadBack() throws {
        let doc = suggestion("7/12", "m2", .suggested).doc
        #expect(SuggestionDoc.statusUpdate(.rejected).count == 1)
        var data = doc.data()
        data.merge(SuggestionDoc.statusUpdate(.rejected)) { _, new in new }
        #expect(SuggestionDoc(data: data)?.status == .rejected)
        #expect(SuggestionDoc(data: data)?.misconceptionId == "m2", "without an id, the id stays")
        data.merge(SuggestionDoc.statusUpdate(.confirmed, misconceptionId: "m1")) { _, new in new }
        #expect(SuggestionDoc(data: data)?.status == .confirmed)
        #expect(SuggestionDoc(data: data)?.misconceptionId == "m1")

        let move = TicketDoc.groupOverrideUpdate(seat: 7, group: .misconception("m1"))
        #expect(move.path == ["groupOverrides", "7"])
        #expect(move.value == "m:m1")
        #expect(TicketDoc.groupOverrideUpdate(seat: 7, group: .closeLook).value == "close_look")
        #expect(TicketDoc.groupOverrideUpdate(seat: 7, group: nil).value == nil, "nil deletes the move")
        var ticketData = ticket(overrides: [3: .ready]).data()
        var moves = try #require(ticketData["groupOverrides"] as? [String: Any])
        moves[move.path[1]] = move.value
        ticketData["groupOverrides"] = moves
        #expect(TicketDoc(data: ticketData)?.groupOverrides == [3: .ready, 7: .misconception("m1")])
    }

    /// R7b: images with fewer crops than boxes, images of another capture, no class size: nothing crashes.
    @Test func documentsThatFallShortDoNotCrash() {
        let data = results([slip(1)], [], seatCount: 0)
        #expect(data.diagnosis.submitted == [1])
        #expect(data.diagnosis.missing.isEmpty)

        let review = toReviewSlip(data.slips[0])
        let short = SlipImagesDoc(
            ticketId: ticketId, seat: 1, captureId: "cap-1", boxesView: Data([0]), boxesViewReversed: Data([0]),
            boxes: [Data([0x01])], deleteAfter: nil)
        #expect(reviewItem(review, question: 1, images: [review.id: short])?.crop == Data([0x01]))
        #expect(reviewItem(review, question: 2, images: [review.id: short])?.crop == nil)
        #expect(reviewItem(review, question: 5, images: [review.id: short]) == nil, "the ticket has 4 questions")
        #expect(reviewItem(review, question: 0, images: [review.id: short]) == nil)
        var other = short
        other.captureId = "cap-0"
        #expect(reviewItem(review, question: 1, images: [review.id: other])?.crop == nil, "images of another capture")
    }
}
