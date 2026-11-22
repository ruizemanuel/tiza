import Foundation
import Testing
@testable import TizaCore

// The reading queue's pure parts against the `boxStates`, `rearm` and `connectivity` sections of web.json, which
// web/test/swiftVectors.test.ts generates from the web's functions (Task 1); then what has no vector: the cases of
// web/test/boxStates.test.ts the vectors leave out, readView's numbering and reversal, and isNetworkFailure (plan D6).
// Every failure names its case, and every section has a floor on its case count, so a vector file that lost cases
// fails too.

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

private func boxReadings(_ json: Any?, _ name: String) throws -> [BoxReading] {
    let items = try #require(json as? [[String: Any]], "\(name): readings")
    return try items.map {
        BoxReading(
            reading: try #require(parseReading($0), "\(name): a reading that does not parse"),
            box: try #require($0["box"] as? Int, "\(name): box"))
    }
}

private func roleAttempts(_ json: Any?, _ name: String) throws -> RoleAttempts {
    let e = try #require(json as? [String: Any], "\(name): an attempts entry")
    return RoleAttempts(
        count: try #require(e["count"] as? Int, "\(name): count"),
        failures: try #require(e["failures"] as? Int, "\(name): failures"),
        nextAt: try #require(e["nextAt"] as? NSNumber, "\(name): nextAt").doubleValue,
        exhausted: try #require(e["exhausted"] as? Bool, "\(name): exhausted"),
        lastFailure: e["lastFailure"] as? String,
        models: try #require(e["models"] as? [String], "\(name): models"))
}

private func attemptLog(_ json: Any?, _ name: String) throws -> AttemptLog {
    let object = try #require(json as? [String: Any], "\(name): a log")
    return try object.mapValues { try roleAttempts($0, name) }
}

private func cloudRearm(_ json: Any?, _ name: String) throws -> CloudRearm? {
    if json is NSNull { return nil }
    let object = try #require(json as? [String: Any], "\(name): a mark that is neither null nor an object")
    let keys = try #require(object["keys"] as? [String: Any], "\(name): keys").mapValues { value in
        let entry = try #require(value as? [String: Any], "\(name): a key")
        return RearmKey(
            count: try #require(entry["count"] as? Int, "\(name): count"),
            nextAt: try #require(entry["nextAt"] as? NSNumber, "\(name): nextAt").doubleValue)
    }
    return CloudRearm(captureId: try #require(object["captureId"] as? String, "\(name): captureId"), keys: keys)
}

private func slip(_ json: Any?, _ name: String) throws -> SlipDoc {
    let data = try #require(json as? [String: Any], "\(name): slip")
    return try #require(SlipDoc(data: data), "\(name): the slip decodes")
}

private func types(_ json: Any?, _ name: String) throws -> [AnswerType] {
    let names = try #require(json as? [String], "\(name): types")
    return try names.map { try #require(AnswerType(rawValue: $0), "\(name): \($0)") }
}

private func queueSlip(_ c: [String: Any], _ name: String) throws -> QueueSlip {
    QueueSlip(
        id: "TCKT0001-1", slip: try slip(c["slip"], name), types: try types(c["types"], name), language: .es,
        readings: try boxReadings(c["readings"], name))
}

/// A log as one line: its keys in code-unit order, with every field. Two logs are equal only if their lines are.
private func summary(_ log: AttemptLog) -> String {
    log.sorted { codeUnitLess($0.key, $1.key) }.map { key, a in
        "\(escapedScalars(key)): count=\(a.count) failures=\(a.failures) nextAt=\(a.nextAt) exhausted=\(a.exhausted) "
            + "lastFailure=\(escapedScalars(a.lastFailure)) models=[\(a.models.map(escapedScalars).joined(separator: ", "))]"
    }.joined(separator: "; ")
}

private func summary(_ rearm: CloudRearm?) -> String {
    guard let rearm else { return "null" }
    let keys = rearm.keys.sorted { codeUnitLess($0.key, $1.key) }.map { "\(escapedScalars($0.key)) \($0.value.count) \($0.value.nextAt)" }
    return "\(escapedScalars(rearm.captureId)) [\(keys.joined(separator: ", "))]"
}

private func summary(_ s: ReadingSources) -> String {
    "sources=\(s.sources.map(\.rawValue)) models=[\(s.models.map(escapedScalars).joined(separator: ", "))]"
}

@Suite struct QueueVectorTests {
    // MARK: - boxStates

    @Test func displayStatusMatchesWeb() throws {
        let cases = try webSection("boxStates", "displayStatus")
        #expect(cases.count >= 11)
        for c in cases {
            let n = name(c)
            let s = try #require(c["state"] as? [String: Any], "\(n): state")
            let state = BoxState(
                status: try #require(BoxStatus(rawValue: s["status"] as? String ?? ""), "\(n): status"),
                value: s["value"] as? String, blank: s["blank"] as? Bool ?? false,
                illegible: s["illegible"] as? Bool ?? false, candidates: s["candidates"] as? [String] ?? [],
                resolvedBy: (s["resolvedBy"] as? String).flatMap(ResolvedBy.init(rawValue:)),
                reason: (s["reason"] as? String).flatMap(BoxReason.init(rawValue:)))
            let expected = try #require(c["expect"] as? String, "\(n): expect")
            #expect(displayStatus(state, log: try attemptLog(c["log"], n)).rawValue == expected, "\(n)")
        }
    }

    @Test func readingOpenMatchesWeb() throws {
        let cases = try webSection("boxStates", "readingOpen")
        #expect(cases.count >= 9)
        for c in cases {
            let n = name(c)
            let expected = try #require(c["expect"] as? Bool, "\(n): expect")
            #expect(readingOpen(try queueSlip(c, n)) == expected, "\(n)")
        }
    }

    @Test func slipSourcesMatchesWeb() throws {
        let cases = try webSection("boxStates", "slipSources")
        #expect(cases.count >= 7)
        for c in cases {
            let n = name(c)
            let e = try #require(c["expect"] as? [String: Any], "\(n): expect")
            let expected = ReadingSources(
                sources: try #require(e["sources"] as? [String], "\(n): sources").map {
                    try #require(InferenceSource(rawValue: $0), "\(n): \($0)")
                },
                models: try #require(e["models"] as? [String], "\(n): models"))
            let readings = try boxReadings(c["readings"], n)
            #expect(summary(slipSources(readings)) == summary(expected), "\(n)")
            // A slip of one box is that box's sources.
            if Set(readings.map(\.box)).count == 1 {
                #expect(summary(boxSources(readings.map(\.reading))) == summary(expected), "\(n), boxSources")
            }
        }
    }

    // MARK: - rearm

    @Test func cloudRearmForMatchesWeb() throws {
        let cases = try webSection("rearm", "cloudRearmFor")
        #expect(cases.count >= 5)
        for c in cases {
            let n = name(c)
            #expect(summary(cloudRearmFor(try slip(c["slip"], n))) == summary(try cloudRearm(c["expect"], n)), "\(n)")
        }
    }

    @Test func applyCloudRearmMatchesWeb() throws {
        let cases = try webSection("rearm", "applyCloudRearm")
        #expect(cases.count >= 4)
        for c in cases {
            let n = name(c)
            let captureId = try #require(c["captureId"] as? String, "\(n): captureId")
            let got = applyCloudRearm(try attemptLog(c["log"], n), try cloudRearm(c["rearm"], n), captureId: captureId)
            #expect(summary(got) == summary(try attemptLog(c["expect"], n)), "\(n)")
        }
    }

    @Test func cloudWorkLeftMatchesWeb() throws {
        let cases = try webSection("rearm", "cloudWorkLeft")
        #expect(cases.count >= 7)
        for c in cases {
            let n = name(c)
            let l = try #require(c["lists"] as? [String: Any], "\(n): lists")
            let lists = ModelLists(
                reader1: try #require(l["reader1"] as? [String], "\(n): reader1"),
                reader2: try #require(l["reader2"] as? [String], "\(n): reader2"),
                arbiter: try #require(l["arbiter"] as? [String], "\(n): arbiter"))
            let p = try #require(c["policy"] as? [String: Any], "\(n): policy")
            let policy = ConsensusPolicy(arbiterAutoAccept: try #require(p["arbiterAutoAccept"] as? Bool, "\(n): policy"))
            let expected = try #require(c["expect"] as? Bool, "\(n): expect")
            let got = cloudWorkLeft(try queueSlip(c, n), pending: try cloudRearm(c["pending"], n), lists: lists, policy: policy)
            #expect(got == expected, "\(n)")
        }
    }

    // MARK: - connectivity

    @Test func probeDelayMatchesWeb() throws {
        let cases = try webSection("connectivity", "probeDelay")
        #expect(cases.count >= 5)
        for c in cases {
            let n = name(c)
            let attempt = try #require(c["attempt"] as? Int, "\(n): attempt")
            let expected = try #require(c["expect"] as? NSNumber, "\(n): expect").doubleValue
            #expect(probeDelay(attempt: attempt) == expected, "\(n)")
        }
    }

    // MARK: - boxStates.test.ts cases without a vector

    private static let threeTypes: [AnswerType] = [.integer, .integer, .choice]

    private func slip3(cropFlags: [Bool] = [false, false, false], attempts: SlipAttempts? = nil) -> SlipDoc {
        SlipDoc(
            ticketId: "TCKT0001", seat: 1, captureId: "cap-1", capturedAt: 1, capturedBy: "dev-a", boxCount: 3,
            refined: true, cropFlags: cropFlags, boxFit: [.box, .box, .box], sample: false, claim: nil,
            attempts: attempts ?? SlipAttempts(captureId: "cap-1", log: [:], exhaustedBoxes: []))
    }

    private func view(_ box: Int, _ raw: String, _ role: ReaderRole = .cloudBoxesView, model: String = "gemini-3.5-flash-lite")
        -> BoxReading
    {
        BoxReading(
            reading: Reading(readerId: role, kind: .boxesView, source: .inCloud, model: model, raw: raw, at: role == .cloudBoxesView ? 3 : 4),
            box: box)
    }

    private func line(_ states: [BoxState]) -> [String] {
        states.map { "\($0.status.rawValue) \($0.reason?.rawValue ?? "null")" }
    }

    private let policy = ConsensusPolicy(arbiterAutoAccept: false)

    @Test func displayStatesUseTheSavedExhaustedBoxes() {
        // An exhausted box shows needs_review although whoever looks has no recipe.
        let slip = slip3(attempts: SlipAttempts(captureId: "cap-1", log: [:], exhaustedBoxes: [2]))
        let states = displayStates(slip, readings: [view(1, "4"), view(2, "7"), view(3, "B")], types: Self.threeTypes, policy: policy)
        #expect(line(states) == ["pending null", "needs_review retries_exhausted", "pending null"])
    }

    @Test func displayStatesDropAnotherCapturesExhaustedBoxes() {
        let slip = slip3(attempts: SlipAttempts(captureId: "cap-0", log: [:], exhaustedBoxes: [1, 2, 3]))
        #expect(line(displayStates(slip, readings: [], types: Self.threeTypes, policy: policy)) == ["pending null", "pending null", "pending null"])
        #expect(storedAttempts(slip).exhaustedBoxes.isEmpty && storedAttempts(slip).log.isEmpty)
    }

    @Test func displayStatesSendAFlaggedCropToReview() {
        let readings = (1...3).flatMap { [view($0, "7"), view($0, "7", .cloudBoxesViewReversed, model: "gemini-3.1-flash-lite")] }
        let states = displayStates(slip3(cropFlags: [false, true, false]), readings: readings, types: [.integer, .integer, .integer], policy: policy)
        #expect(line(states) == ["accepted null", "needs_review crop_flagged", "accepted null"])
    }

    @Test func cropFlagsShorterOrLongerThanTheTypesDoNotTrap() {
        // The decoder does not tie cropFlags to boxCount: a missing flag is false, as the web's `cropFlags[i] === true`.
        let readings = (1...3).flatMap { [view($0, "7"), view($0, "7", .cloudBoxesViewReversed, model: "gemini-3.1-flash-lite")] }
        let short = displayStates(slip3(cropFlags: [true]), readings: readings, types: [.integer, .integer, .integer], policy: policy)
        #expect(line(short) == ["needs_review crop_flagged", "accepted null", "accepted null"])
        let long = displayStates(slip3(cropFlags: [false, false, false, true, true]), readings: readings, types: [.integer, .integer, .integer], policy: policy)
        #expect(line(long) == ["accepted null", "accepted null", "accepted null"])
        #expect(line(displayStates(slip3(cropFlags: []), readings: [], types: [], policy: policy)).isEmpty)
    }

    @Test func slipStatesPassThePlansExhaustedBoxes() {
        let log: AttemptLog = [
            "cloud:boxes_view_reversed": RoleAttempts(
                count: 4, failures: 4, nextAt: 0, exhausted: true, lastFailure: "model_error", models: ["gemini-3.1-flash-lite"])
        ]
        let q = QueueSlip(
            id: "TCKT0001-1", slip: slip3(attempts: SlipAttempts(captureId: "cap-1", log: log, exhaustedBoxes: [])),
            types: Self.threeTypes, language: .es, readings: [view(1, "4"), view(2, "7"), view(3, "B")])
        let lists = ModelLists(
            reader1: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"], reader2: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
            arbiter: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"])
        let (states, plan) = slipStates(q, decision: .cloud, lists: lists, policy: policy, online: true, now: 10)
        #expect(plan == SlipPlan(calls: [], wakeAt: nil, exhaustedBoxes: [1, 2, 3]))
        #expect(states.map { $0.reason?.rawValue } == ["retries_exhausted", "retries_exhausted", "retries_exhausted"])
    }

    // MARK: - readView

    /// Answers every call with `text` and keeps the calls.
    private final class ViewClient: ModelClient, @unchecked Sendable {
        private let lock = NSLock()
        private var seen: [ModelCall] = []
        private let text: String
        init(_ text: String) { self.text = text }
        var calls: [ModelCall] { lock.withLock { seen } }
        func generate(_ call: ModelCall) async throws -> ModelResponse {
            lock.withLock { seen.append(call) }
            return ModelResponse(text: text, source: .inCloud)
        }
    }

    private let three = SlipToRead(
        boxes: [(n: 1, type: .integer, jpeg: Data("box 1".utf8)), (n: 2, type: .integer, jpeg: Data("box 2".utf8)),
                (n: 3, type: .choice, jpeg: Data("box 3".utf8))],
        boxesView: Data("view".utf8), boxesViewReversed: Data("reversed".utf8), language: .es)

    @Test func readViewRejectsShiftedNumbering() async throws {
        // A numbering that is off invalidates every entry of the answer, not only the one too many.
        let answers = [
            ("from 2 to 4", #"{"answers":[{"box":2,"text":"7"},{"box":3,"text":"9"},{"box":4,"text":"B"}]}"#, "box 4 outside 1..3"),
            ("from 0 to 2", #"{"answers":[{"box":0,"text":"7"},{"box":1,"text":"9"},{"box":2,"text":"B"}]}"#, "box 0 outside 1..3"),
            ("repeated", #"{"answers":[{"box":1,"text":"7"},{"box":1,"text":"9"}]}"#, "box 1 repeated"),
        ]
        for (what, text, problem) in answers {
            for role in [ReaderRole.cloudBoxesView, .cloudBoxesViewReversed] {
                let client = ViewClient(text)
                let run = await readView(client, role: role, slip: three, model: "gemini-3.1-flash-lite", now: { 7 })
                #expect(run.readings.isEmpty, "\(what), \(role)")
                let failure = try #require(run.failures.first, "\(what), \(role)")
                #expect(run.failures.count == 1, "\(what), \(role)")
                #expect(failure.readerId == role && failure.model == "gemini-3.1-flash-lite", "\(what), \(role)")
                #expect(failure.failure == "bad_json" && failure.at == 7 && failure.ms >= 0, "\(what), \(role)")
                #expect(failure.detail.hasPrefix(problem), "\(what), \(role): \(failure.detail)")
                // The detail keeps what the view read.
                #expect(failure.detail.contains(#""7""#) && failure.detail.contains(#""9""#), "\(what), \(role)")
                #expect(failure.error == nil, "\(what), \(role)")
            }
        }

        // A view that answers only some boxes leaves the others without a reading, and is not a failure.
        let partial = await readView(
            ViewClient(#"{"answers":[{"box":1,"text":"7"}]}"#), role: .cloudBoxesView, slip: three,
            model: "gemini-3.1-flash-lite", now: { 7 })
        #expect(partial.failures.isEmpty)
        #expect(partial.readings.mapValues(\.raw) == [1: "7"])

        // A failed call leaves no reading, and its failure carries the role, the model and the client's error.
        let failing = await readView(FailingClient(), role: .cloudBoxesViewReversed, slip: three, model: "gemini-3.1-flash-lite", now: { 7 })
        #expect(failing.readings.isEmpty)
        let failure = try #require(failing.failures.first)
        #expect(failure.failure == "model_error" && failure.readerId == .cloudBoxesViewReversed && failure.at == 7)
        #expect((failure.error as? URLError)?.code == .notConnectedToInternet)
    }

    private struct FailingClient: ModelClient {
        func generate(_ call: ModelCall) async throws -> ModelResponse { throw URLError(.notConnectedToInternet) }
    }

    @Test func readViewReversedMapsBoxesBack() async throws {
        let client = ViewClient(#"{"answers":[{"box":1,"text":"30"},{"box":2,"text":"B"},{"box":3,"text":"10"}]}"#)
        let run = await readView(client, role: .cloudBoxesViewReversed, slip: three, model: "gemini-3.1-flash-lite", now: { 7 })
        let call = try #require(client.calls.first)
        #expect(client.calls.count == 1)
        #expect(call.route == .cloud && call.cloudModel == "gemini-3.1-flash-lite")
        #expect(call.image == three.boxesViewReversed)
        // The reversed image shows box 3 first: its entry 1 is box 3, with box 3's type.
        #expect(call.userText.contains("Box 1: The box contains one capital letter"))
        #expect(run.failures.isEmpty)
        // The entry box: k goes to box n + 1 − k.
        #expect(run.readings.mapValues(\.raw) == [3: "30", 2: "B", 1: "10"])
        let r = try #require(run.readings[3])
        #expect(r.readerId == .cloudBoxesViewReversed && r.kind == .boxesView && r.source == .inCloud)
        #expect(r.model == "gemini-3.1-flash-lite" && r.at == 7 && r.ms != nil && !r.illegible)

        // The straight view reads boxesView and keeps the numbering.
        let straight = ViewClient(#"{"answers":[{"box":1,"text":"30"},{"box":2,"text":"B"},{"box":3,"text":"10"}]}"#)
        let forward = await readView(straight, role: .cloudBoxesView, slip: three, model: "gemini-3.5-flash-lite", now: { 8 })
        #expect(straight.calls.first?.image == three.boxesView)
        #expect(forward.readings.mapValues(\.raw) == [1: "30", 2: "B", 3: "10"])
        #expect(forward.readings[1]?.readerId == .cloudBoxesView && forward.readings[1]?.model == "gemini-3.5-flash-lite")
    }

    // MARK: - isNetworkFailure (plan D6)

    @Test func isNetworkFailureFollowsD6() {
        let network: [URLError.Code] = [
            .notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
            .timedOut, .dataNotAllowed, .internationalRoamingOff,
        ]
        for code in network {
            #expect(isNetworkFailure(URLError(code)), "\(code)")
            #expect(isNetworkFailure(NSError(domain: NSURLErrorDomain, code: code.rawValue)), "NSError \(code)")
        }
        for code in [URLError.Code.badServerResponse, .cancelled, .badURL, .userAuthenticationRequired, .cannotDecodeContentData] {
            #expect(!isNetworkFailure(URLError(code)), "\(code)")
        }

        // Found under NSUnderlyingErrorKey, at any depth.
        let deep = NSError(
            domain: "FirebaseAI", code: 1,
            userInfo: [NSUnderlyingErrorKey: NSError(domain: "Wrapper", code: 2, userInfo: [NSUnderlyingErrorKey: URLError(.timedOut)])])
        #expect(isNetworkFailure(deep))
        let deepOther = NSError(domain: "FirebaseAI", code: 1, userInfo: [NSUnderlyingErrorKey: URLError(.badServerResponse)])
        #expect(!isNetworkFailure(deepOther))

        // Firestore `unavailable`, by its domain and code; another Firestore code is not the network.
        #expect(isNetworkFailure(NSError(domain: "FIRFirestoreErrorDomain", code: 14)))
        #expect(isNetworkFailure(NSError(domain: "X", code: 0, userInfo: [NSUnderlyingErrorKey: NSError(domain: "FIRFirestoreErrorDomain", code: 14)])))
        #expect(!isNetworkFailure(NSError(domain: "FIRFirestoreErrorDomain", code: 7)))
        #expect(!isNetworkFailure(NSError(domain: "OtherDomain", code: 14)))
        #expect(!isNetworkFailure(NSError(domain: "OtherDomain", code: NSURLErrorNotConnectedToInternet)))

        struct ModelOverloaded: Error {}
        #expect(!isNetworkFailure(ModelOverloaded()))
        #expect(!isNetworkFailure(CancellationError()))
    }
}
