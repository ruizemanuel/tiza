import Foundation
import Testing
@testable import TizaCore

// The vectors in `Vectors/` are copies of `shared/vectors` (`npm run vectors:sync`): they are the contract with the
// TypeScript reference in `shared/src/reading/`. Every failure names its case.

private func vectorURL(_ name: String) throws -> URL {
    try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Vectors"))
}

private func loadVectors<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(contentsOf: vectorURL(name)))
}

private enum VectorError: Error {
    case unknown(String)
}

/// Non-ASCII and control scalars as `\u{…}`: two escaped strings are equal only if their scalars are.
private func escaped(_ s: String?) -> String {
    guard let s else { return "null" }
    let body = s.unicodeScalars.map { $0.isASCII && $0.value >= 0x20 ? String($0) : String(format: "\\u{%04X}", $0.value) }
    return "\"" + body.joined() + "\""
}

private func number(_ d: Double?) -> String {
    d.map { "\($0)" } ?? "null"
}

// MARK: - Shared JSON shapes

private struct ReadingJSON: Decodable {
    let readerId: ReaderRole
    let kind: ReadingKind
    let source: InferenceSource
    let model: String
    let raw: String
    let mark: String?
    let ms: Double?
    let at: Double

    var reading: Reading {
        Reading(
            readerId: readerId, kind: kind, source: source, model: model, raw: raw, illegible: mark == "illegible",
            ms: ms, at: at)
    }
}

private struct PolicyJSON: Decodable {
    let arbiterAutoAccept: Bool
    var policy: ConsensusPolicy { ConsensusPolicy(arbiterAutoAccept: arbiterAutoAccept) }
}

private struct DecisionJSON: Decodable {
    let recipe: String
    let reading2: String?
    let arbiter: Bool?
    let why: String?

    func decision() throws -> RecipeDecision {
        switch recipe {
        case "local":
            guard let reading2, let which = LocalReading2(rawValue: reading2), let arbiter else {
                throw VectorError.unknown("local recipe without reading2 or arbiter")
            }
            return .local(reading2: which, arbiter: arbiter)
        case "cloud":
            return .cloud
        case "wait":
            guard let why, let reason = WaitReason(rawValue: why) else { throw VectorError.unknown("wait: \(why ?? "nil")") }
            return .wait(reason)
        case "none":
            #expect(why == "no_reader")
            return .none
        default:
            throw VectorError.unknown(recipe)
        }
    }
}

private struct RoleAttemptsJSON: Decodable {
    let count: Int
    let failures: Int
    let nextAt: Double
    let exhausted: Bool
    let lastFailure: String?
    let models: [String]

    var attempts: RoleAttempts {
        RoleAttempts(
            count: count, failures: failures, nextAt: nextAt, exhausted: exhausted, lastFailure: lastFailure,
            models: models)
    }
}

// MARK: - Consensus

private struct ConsensusVector: Decodable {
    struct Context: Decodable {
        let cropFlagged: Bool
        let retriesExhausted: Bool
    }
    struct Expect: Decodable {
        let status: String
        let value: String?
        let blank: Bool
        let illegible: Bool
        let candidates: [String]
        let resolvedBy: String?
        let reason: String?
    }
    let name: String
    let type: AnswerType
    let policy: PolicyJSON
    let readings: [ReadingJSON]
    let ctx: Context?
    let expect: Expect
}

private func summary(
    status: String, value: String?, blank: Bool, illegible: Bool, candidates: [String], resolvedBy: String?,
    reason: String?
) -> String {
    "\(status) value=\(escaped(value)) blank=\(blank) illegible=\(illegible) "
        + "candidates=[\(candidates.map(escaped).joined(separator: ", "))] "
        + "resolvedBy=\(resolvedBy ?? "null") reason=\(reason ?? "null")"
}

private func summary(_ s: BoxState) -> String {
    summary(
        status: s.status.rawValue, value: s.value, blank: s.blank, illegible: s.illegible, candidates: s.candidates,
        resolvedBy: s.resolvedBy?.rawValue, reason: s.reason?.rawValue)
}

private func summary(_ e: ConsensusVector.Expect) -> String {
    summary(
        status: e.status, value: e.value, blank: e.blank, illegible: e.illegible, candidates: e.candidates,
        resolvedBy: e.resolvedBy, reason: e.reason)
}

@Suite struct ReadingVectorTests {
    @Test func consensusMatchesSharedVectors() throws {
        let vectors: [ConsensusVector] = try loadVectors("consensus")
        #expect(!vectors.isEmpty)
        for v in vectors {
            let readings = v.readings.map(\.reading)
            let ctx = v.ctx.map { BoxContext(cropFlagged: $0.cropFlagged, retriesExhausted: $0.retriesExhausted) }
            let expected = summary(v.expect)
            #expect(summary(resolveBox(v.type, readings, v.policy.policy, ctx ?? BoxContext.none)) == expected, "\(v.name)")
            // The reference also runs every case reversed: the order of the array never matters.
            let reversed = Array(readings.reversed())
            #expect(summary(resolveBox(v.type, reversed, v.policy.policy, ctx ?? BoxContext.none)) == expected, "\(v.name), reversed")
        }

        // primaryReadings, as in shared/test/consensus.test.ts.
        func caseReadings(_ n: Int) throws -> [Reading] {
            try #require(vectors.first(where: { $0.name.hasPrefix("#\(n) ") }), "case #\(n)").readings.map(\.reading)
        }
        let firstAllowed = try caseReadings(54)  // c 48 with 3.5, c 48 with 3.1, d 48 with 3.5
        #expect(primaryReadings(firstAllowed) == [firstAllowed[1], firstAllowed[2]])
        #expect(primaryReadings(Array(firstAllowed.reversed())) == [firstAllowed[1], firstAllowed[2]])
        let retried = try caseReadings(38)  // c and d with 3.5, then d with 3.1
        #expect(primaryReadings(retried) == [retried[0], retried[2]])
        let sameModel = try caseReadings(36)
        #expect(primaryReadings(sameModel) == sameModel)
        let oneRole = try caseReadings(56)
        #expect(primaryReadings(oneRole) == [oneRole[0]])
        let withArbiter = try caseReadings(25)
        #expect(primaryReadings(withArbiter) == [withArbiter[0]])
        #expect(primaryReadings(try caseReadings(49)).isEmpty)

        // The total order compares strings by UTF-16 code units, like JavaScript's `<`.
        #expect(codeUnitLess("Z", "a"))
        #expect(codeUnitLess("a", "ab"))
        #expect(!codeUnitLess("a", "a"))
        #expect(codeUnitLess("\u{1F600}", "\u{FF61}"))  // a surrogate pair goes first; by scalar value it would not
        #expect(codeUnitLess("e\u{301}", "\u{E9}"))  // canonically equivalent, yet two strings
        #expect(!codeUnitLess("\u{E9}", "e\u{301}"))

        // So two teacher readings whose raws are canonically equivalent still have a last one, whatever the input order.
        let precomposed = Reading(
            readerId: .teacher, kind: .teacher, source: .teacher, model: teacherModel, raw: "\u{E9}", at: 1)
        let decomposed = Reading(
            readerId: .teacher, kind: .teacher, source: .teacher, model: teacherModel, raw: "e\u{301}", at: 1)
        let policy = ConsensusPolicy(arbiterAutoAccept: true)
        for order in [[precomposed, decomposed], [decomposed, precomposed]] {
            #expect(escaped(resolveBox(.integer, order, policy).value) == escaped("\u{E9}"))
        }
    }

    // MARK: - Routing

    private struct RoutingVector: Decodable {
        struct Input: Decodable {
            let preference: ImagePreference
            let cloudImagesEnabled: Bool
            let localReading2: String
            let deviceCanReadLocal: Bool
            let localReaderActiveWithin24h: Bool
            let online: Bool
            let forceCloud: Bool
        }
        let name: String
        let input: Input
        let expect: DecisionJSON
    }

    @Test func routingMatchesSharedVectors() throws {
        let vectors: [RoutingVector] = try loadVectors("routing")
        #expect(!vectors.isEmpty)
        for v in vectors {
            let i = v.input
            let input = RoutingInput(
                preference: i.preference, cloudImagesEnabled: i.cloudImagesEnabled,
                localReading2: try #require(LocalReading2(rawValue: i.localReading2), "\(v.name)"),
                deviceCanReadLocal: i.deviceCanReadLocal, localReaderActiveWithin24h: i.localReaderActiveWithin24h,
                online: i.online, forceCloud: i.forceCloud)
            #expect(chooseRecipe(input) == (try v.expect.decision()), "\(v.name)")
        }

        // imagesToCloud, as in shared/test/routing.test.ts.
        let table: [(ImagePreference, Bool, Bool)] = [
            (.devicesOnly, true, false), (.auto, true, true), (.cloud, true, true),
            (.devicesOnly, false, false), (.auto, false, false), (.cloud, false, false),
        ]
        for (preference, enabled, expected) in table {
            #expect(
                imagesToCloud(preference: preference, cloudImagesEnabled: enabled) == expected,
                "\(preference.rawValue) with the switch \(enabled)")
        }
    }

    // MARK: - Retries

    private struct PickModelVector: Decodable {
        let name: String
        let list: [String]
        let avoid: [String]
        let attempt: Int
        let expect: String?
    }

    private struct RecordAttemptVector: Decodable {
        struct Outcome: Decodable {
            let ok: Bool
            let failure: String?
        }
        let name: String
        let log: [String: RoleAttemptsJSON]
        let key: String
        let outcome: Outcome
        let model: String
        let now: Double
        let expect: [String: RoleAttemptsJSON]
    }

    private struct PlanSlipVector: Decodable {
        struct Box: Decodable {
            let n: Int
            let type: AnswerType
            let cropFlagged: Bool
            let readings: [ReadingJSON]
        }
        struct Lists: Decodable {
            let reader1: [String]
            let reader2: [String]
            let arbiter: [String]
        }
        struct Call: Decodable {
            let role: ReaderRole
            let model: String
            let boxes: [Int]
        }
        struct Plan: Decodable {
            let calls: [Call]
            let wakeAt: Double?
            let exhaustedBoxes: [Int]
        }
        let name: String
        let decision: DecisionJSON
        let boxes: [Box]
        let log: [String: RoleAttemptsJSON]
        let lists: Lists
        let policy: PolicyJSON
        let online: Bool
        let now: Double
        let expect: Plan
    }

    private struct RetryVectors: Decodable {
        let pickModel: [PickModelVector]
        let recordAttempt: [RecordAttemptVector]
        let planSlip: [PlanSlipVector]
    }

    @Test func pickModelMatchesSharedVectors() throws {
        let vectors = try loadVectors("retry", as: RetryVectors.self).pickModel
        #expect(!vectors.isEmpty)
        for v in vectors {
            let got = pickModel(v.list, avoid: v.avoid, attempt: v.attempt)
            #expect(escaped(got) == escaped(v.expect), "\(v.name)")
        }
    }

    @Test func recordAttemptMatchesSharedVectors() throws {
        let vectors = try loadVectors("retry", as: RetryVectors.self).recordAttempt
        #expect(!vectors.isEmpty)
        for v in vectors {
            let outcome: AttemptOutcome = v.outcome.ok ? .ok : .failed(try #require(v.outcome.failure, "\(v.name)"))
            let got = recordAttempt(v.log.mapValues(\.attempts), key: v.key, outcome: outcome, model: v.model, now: v.now)
            #expect(got == v.expect.mapValues(\.attempts), "\(v.name)")
        }

        // The constants and keys, as in shared/test/retry.test.ts.
        #expect(maxAttempts == 4)
        #expect(retryWaitsMs == [60_000, 240_000, 900_000])
        #expect(retryWaitsMs.count == maxAttempts - 1)
        #expect(cloudTimeoutMs == 60_000)
        #expect(onDeviceTimeoutMs == 120_000)
        #expect(modelMinIntervalMs == 4_000)
        #expect(retryableFailures == ["model_error", "bad_json"])
        #expect(attemptKey(.cloudBoxesView) == "cloud:boxes_view")
        #expect(attemptKey(.cloudBoxesViewReversed) == "cloud:boxes_view_reversed")
        #expect(attemptKey(.nanoBoxesView, box: 3) == "nano:boxes_view")
        #expect(attemptKey(.nanoPerBox, box: 3) == "nano:per_box#3")
        #expect(attemptKey(.cloudArbiter, box: 2) == "cloud:arbiter#2")
    }

    @Test func planSlipMatchesSharedVectors() throws {
        let vectors = try loadVectors("retry", as: RetryVectors.self).planSlip
        #expect(!vectors.isEmpty)
        for v in vectors {
            let boxes = v.boxes.map {
                BoxPlanInput(n: $0.n, type: $0.type, readings: $0.readings.map(\.reading), cropFlagged: $0.cropFlagged)
            }
            let lists = ModelLists(reader1: v.lists.reader1, reader2: v.lists.reader2, arbiter: v.lists.arbiter)
            let got = planSlip(
                try v.decision.decision(), boxes: boxes, log: v.log.mapValues(\.attempts), lists: lists,
                policy: v.policy.policy, online: v.online, now: v.now)
            let expected = SlipPlan(
                calls: v.expect.calls.map { PlannedCall(role: $0.role, model: $0.model, boxes: $0.boxes) },
                wakeAt: v.expect.wakeAt, exhaustedBoxes: v.expect.exhaustedBoxes)
            #expect(got == expected, "\(v.name)")
        }
    }

    // MARK: - parseReading

    private func readingSummary(_ r: Reading?) -> String {
        guard let r else { return "null" }
        return "\(r.readerId.rawValue) \(r.kind.rawValue) \(r.source.rawValue) model=\(escaped(r.model)) "
            + "raw=\(escaped(r.raw)) illegible=\(r.illegible) ms=\(number(r.ms)) at=\(r.at)"
    }

    /// The expected reading, read field by field (not through `parseReading`).
    private func expectedReading(_ json: Any?, _ name: String) throws -> Reading? {
        if json is NSNull { return nil }
        let e = try #require(json as? [String: Any], "\(name): expect is neither null nor an object")
        func string(_ key: String) throws -> String { try #require(e[key] as? String, "\(name): \(key)") }
        let (readerId, kind, source) = (try string("readerId"), try string("kind"), try string("source"))
        let mark = e["mark"] as? String
        #expect(mark == nil || mark == "illegible", "\(name)")
        return Reading(
            readerId: try #require(ReaderRole(rawValue: readerId), "\(name)"),
            kind: try #require(ReadingKind(rawValue: kind), "\(name)"),
            source: try #require(InferenceSource(rawValue: source), "\(name)"),
            model: try string("model"),
            raw: try string("raw"),
            illegible: mark == "illegible",
            ms: (e["ms"] as? NSNumber)?.doubleValue,
            at: try #require(e["at"] as? NSNumber, "\(name)").doubleValue)
    }

    @Test func parseReadingMatchesContracts() throws {
        // JSONSerialization, not JSONDecoder: numbers arrive as NSNumber, the way Firestore hands them over.
        let root = try #require(
            try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL("contracts"))) as? [String: Any])
        let cases = try #require(root["parseReading"] as? [[String: Any]])
        #expect(!cases.isEmpty)
        for c in cases {
            let name = try #require(c["name"] as? String)
            guard let input = c["input"] as? [String: Any] else {
                #expect(c["expect"] is NSNull, "\(name): an input that is not an object must expect null")
                continue
            }
            #expect(readingSummary(parseReading(input)) == readingSummary(try expectedReading(c["expect"], name)), "\(name)")
        }

        // What JSON cannot carry: Firestore's Int64 and Double, non-finite numbers and booleans (also NSNumber).
        let cloud: [String: Any] = [
            "readerId": "cloud:boxes_view", "kind": "boxes_view", "source": "IN_CLOUD", "model": "gemini-3.5-flash-lite",
            "raw": "48", "ms": 812.5, "at": Int64(1_763_650_000_000),
        ]
        let parsed = try #require(parseReading(cloud))
        #expect(parsed.at == 1_763_650_000_000)
        #expect(parsed.ms == 812.5)
        for at in [Double.nan, Double.infinity, -Double.infinity, true, NSNull()] as [Any] {
            var r = cloud
            r["at"] = at
            #expect(parseReading(r) == nil, "at \(at)")
        }
        for ms in [Double.nan, Double.infinity, -1, false, NSNull()] as [Any] {
            var r = cloud
            r["ms"] = ms
            #expect(parseReading(r) == nil, "ms \(ms)")
        }
    }
}
