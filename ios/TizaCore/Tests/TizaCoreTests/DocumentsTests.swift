import Foundation
import Testing
@testable import TizaCore

// web.json `schema` is the contract with parseReadingBatch, currentReadings and claimDecision of
// web/src/data/schema.ts. The rest pins the documents against web/src/data/schema.ts and codec.ts: what iOS writes is
// compared through `shape`, which spells every value out the way Firestore stores it (int, double, bool, string,
// bytes, null), so a missing key, an NSNull too many and an Int64 that should be a Double all show. Every failure
// names its case.

// MARK: - Firestore values

/// How Firestore stores `value`. The SDK reads an NSNumber by its objCType: an Int64 is an integer, a Double a
/// double and a Bool (a CFBoolean) a boolean; Data is bytes and NSNull is null.
private func shape(_ value: Any) -> String {
    switch value {
    case is NSNull:
        return "null"
    case let string as String:
        return escapedScalars(string)
    case let bytes as Data:
        return "bytes(" + bytes.map { String(format: "%02x", $0) }.joined() + ")"
    case let array as [Any]:
        return "[" + array.map(shape).joined(separator: ", ") + "]"
    case let object as [String: Any]:
        return "{" + object.sorted { $0.key < $1.key }.map { "\($0.key): \(shape($0.value))" }.joined(separator: ", ") + "}"
    case let number as NSNumber:
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return "bool(\(number.boolValue))" }
        return CFNumberIsFloatType(number as CFNumber) ? "double(\(number.doubleValue))" : "int(\(number.int64Value))"
    default:
        return "unexpected \(type(of: value))"
    }
}

/// `value` as the SDK hands it back once stored: Foundation objects, every number an NSNumber of the kind Firestore
/// kept.
private func stored(_ value: Any) -> Any {
    switch value {
    case is NSNull:
        return NSNull()
    case let string as String:
        return string as NSString
    case let bytes as Data:
        return bytes as NSData
    case let array as [Any]:
        return array.map(stored) as NSArray
    case let object as [String: Any]:
        return object.mapValues(stored) as NSDictionary
    case let number as NSNumber:
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return NSNumber(value: number.boolValue) }
        return CFNumberIsFloatType(number as CFNumber) ? NSNumber(value: number.doubleValue) : NSNumber(value: number.int64Value)
    default:
        return value
    }
}

private func storedData(_ data: [String: Any]) throws -> [String: Any] {
    try #require(stored(data) as? [String: Any])
}

// MARK: - Fixtures

private let t0 = 1_763_650_000_000.0
private let t0Int = Int64(1_763_650_000_000)

private let classDoc = ClassDoc(
    name: "4° B", grade: "4", language: .es, seatCount: 28, roster: Data([0x01, 0xfe]), createdAt: t0, demo: false)

private var classShape: [String: Any] {
    [
    "name": "4° B", "grade": "4", "language": "es", "seatCount": Int64(28), "roster": Data([0x01, 0xfe]),
    "createdAt": t0Int, "demo": false,
    ]
}

private func content(questions: Int = 4) -> TicketContent {
    let all = [
        Question(n: 1, prompt: "1/2 + 1/4", type: .fraction, key: "3/4", acceptEquivalentFractions: true),
        Question(n: 2, prompt: "3 × 4", type: .integer, key: "12", acceptEquivalentFractions: false),
        Question(n: 3, prompt: "0,5 + 0,25", type: .decimal, key: "0.75", acceptEquivalentFractions: false),
        Question(n: 4, prompt: "¿Cuál es mayor?", type: .choice, key: "B", acceptEquivalentFractions: false),
        Question(n: 5, prompt: "10 % de 50", type: .percent, key: "5", acceptEquivalentFractions: false),
        Question(n: 6, prompt: "Un número par", type: .word, key: "ocho", acceptEquivalentFractions: false),
    ]
    return TicketContent(
        topic: "Fracciones", grade: "4", language: .es, questions: Array(all.prefix(questions)),
        misconceptions: [
            Misconception(id: "m1", name: "Suma denominadores", explanation: "Suma arriba y abajo.", hint: "Mirá abajo.")
        ],
        errorMap: [ErrorMapEntry(question: 1, answer: "2/6", misconceptionId: "m1")])
}

private let approvedTicket = TicketDoc(
    content: content(), classId: "class-1", status: .approved, layoutId: "T1", createdAt: t0, approvedAt: t0 + 60_000,
    generatedBy: GeneratedBy(source: .inCloud, model: "gemini-3.5-flash"),
    groupOverrides: [3: .ready, 12: .misconception("m1")], demo: false)

private let draftTicket = TicketDoc(
    content: content(questions: 5), classId: "class-1", status: .draft, layoutId: "T1", createdAt: t0, approvedAt: nil,
    generatedBy: nil, groupOverrides: [:], demo: true)

private func questionShape(_ n: Int64, _ prompt: String, _ type: String, _ key: String, _ accept: Bool) -> [String: Any] {
    ["n": n, "prompt": prompt, "type": type, "key": key, "acceptEquivalentFractions": accept]
}

private var approvedTicketShape: [String: Any] {
    [
    "topic": "Fracciones", "grade": "4", "language": "es",
    "questions": [
        questionShape(1, "1/2 + 1/4", "fraction", "3/4", true), questionShape(2, "3 × 4", "integer", "12", false),
        questionShape(3, "0,5 + 0,25", "decimal", "0.75", false), questionShape(4, "¿Cuál es mayor?", "choice", "B", false),
    ],
    "misconceptions": [
        ["id": "m1", "name": "Suma denominadores", "explanation": "Suma arriba y abajo.", "hint": "Mirá abajo."]
    ],
    "errorMap": [["question": Int64(1), "answer": "2/6", "misconceptionId": "m1"] as [String: Any]],
    "classId": "class-1", "status": "approved", "layoutId": "T1", "createdAt": t0Int, "approvedAt": t0Int + 60_000,
    "generatedBy": ["source": "IN_CLOUD", "model": "gemini-3.5-flash"],
    "groupOverrides": ["3": "ready", "12": "m:m1"], "demo": false,
    ]
}

private let slipDoc = SlipDoc(
    ticketId: "TICKET01", seat: 3, captureId: "c2", capturedAt: t0, capturedBy: "ios-1", boxCount: 4, refined: true,
    cropFlags: [false, true, false, false], boxFit: [.box, .slip, .box, .box], sample: false,
    claim: SlipClaim(deviceId: "ios-1", until: t0 + 120_000),
    attempts: SlipAttempts(
        captureId: "c2",
        log: [
            "cloud:boxes_view": RoleAttempts(
                count: 1, failures: 0, nextAt: t0 + 60_000, exhausted: false, lastFailure: nil,
                models: ["gemini-3.1-flash-lite"]),
            "cloud:arbiter#2": RoleAttempts(
                count: 2, failures: 2, nextAt: t0 + 300_000, exhausted: true, lastFailure: "blocked",
                models: ["gemini-3.5-flash", "gemini-3.1-flash-lite"]),
        ],
        exhaustedBoxes: [2]),
    cloudRearm: CloudRearm(captureId: "c2", keys: ["cloud:arbiter#2": RearmKey(count: 2, nextAt: t0 + 300_000)]))

private var slipShape: [String: Any] {
    [
    "ticketId": "TICKET01", "seat": Int64(3), "captureId": "c2", "capturedAt": t0Int, "capturedBy": "ios-1",
    "boxCount": Int64(4), "refined": true, "cropFlags": [false, true, false, false], "boxFit": ["box", "slip", "box", "box"],
    "sample": false, "claim": ["deviceId": "ios-1", "until": t0Int + 120_000] as [String: Any],
    "attempts": [
        "captureId": "c2",
        "log": [
            "cloud:boxes_view": [
                "count": Int64(1), "failures": Int64(0), "nextAt": t0Int + 60_000, "exhausted": false,
                "lastFailure": NSNull(), "models": ["gemini-3.1-flash-lite"],
            ] as [String: Any],
            "cloud:arbiter#2": [
                "count": Int64(2), "failures": Int64(2), "nextAt": t0Int + 300_000, "exhausted": true,
                "lastFailure": "blocked", "models": ["gemini-3.5-flash", "gemini-3.1-flash-lite"],
            ] as [String: Any],
        ] as [String: Any],
        "exhaustedBoxes": [Int64(2)],
    ] as [String: Any],
    "cloudRearm": [
        "captureId": "c2", "keys": ["cloud:arbiter#2": ["count": Int64(2), "nextAt": t0Int + 300_000]],
    ] as [String: Any],
    ]
}

/// The slip as a capture leaves it: no claim, empty attempts of its capture and no rearm.
private let freshSlip = SlipDoc(
    ticketId: "TICKET01", seat: 3, captureId: "c2", capturedAt: t0, capturedBy: "ios-1", boxCount: 4, refined: false,
    cropFlags: [true, true, true, true], boxFit: [.slip, .slip, .slip, .slip], sample: true, claim: nil,
    attempts: SlipAttempts(captureId: "c2", log: [:], exhaustedBoxes: []))

private let images = SlipImagesDoc(
    ticketId: "TICKET01", seat: 3, captureId: "c2", boxesView: Data([1, 2, 3]), boxesViewReversed: Data([4, 5]),
    boxes: [Data([6]), Data([7]), Data([8]), Data([9])], deleteAfter: nil)

private var imagesShape: [String: Any] {
    [
    "ticketId": "TICKET01", "seat": Int64(3), "captureId": "c2", "boxesView": Data([1, 2, 3]),
    "boxesViewReversed": Data([4, 5]), "boxes": [Data([6]), Data([7]), Data([8]), Data([9])], "deleteAfter": NSNull(),
    ]
}

private let batch = ReadingBatchDoc(
    ticketId: "TICKET01", seat: 3, captureId: "c2", deviceId: "ios-1",
    readings: [
        BoxReading(
            reading: Reading(
                readerId: .cloudBoxesView, kind: .boxesView, source: .inCloud, model: "gemini-3.1-flash-lite", raw: "12",
                ms: 900, at: t0),
            box: 2),
        BoxReading(
            reading: Reading(
                readerId: .teacher, kind: .teacher, source: .teacher, model: "teacher", raw: "", illegible: true,
                at: t0 + 1),
            box: 4),
    ])

private var batchShape: [String: Any] {
    [
    "ticketId": "TICKET01", "seat": Int64(3), "captureId": "c2", "deviceId": "ios-1",
    "readings": [
        [
            "readerId": "cloud:boxes_view", "kind": "boxes_view", "source": "IN_CLOUD", "model": "gemini-3.1-flash-lite",
            "raw": "12", "ms": 900.0, "at": t0Int, "box": Int64(2),
        ] as [String: Any],
        [
            "readerId": "teacher", "kind": "teacher", "source": "TEACHER", "model": "teacher", "raw": "",
            "mark": "illegible", "at": t0Int + 1, "box": Int64(4),
        ] as [String: Any],
    ],
    ]
}

private let device = DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: t0)

private let suggestion = SuggestionDoc(
    ticketId: "TICKET01", question: 2, answer: "13", misconceptionId: "m1", newMisconception: nil, status: .suggested,
    source: .inCloud, model: "gemini-3.5-flash")

private let newMisconceptionSuggestion = SuggestionDoc(
    ticketId: "TICKET01", question: 1, answer: "2/6", misconceptionId: nil,
    newMisconception: NewMisconception(name: "Suma todo", explanation: "Suma numeradores y denominadores.", hint: "Mirá."),
    status: .confirmed, source: .inCloud, model: "gemini-3.5-flash")

private let plan = PlanDoc(
    ticketId: "TICKET01",
    plan: [
        "summary": .string("Repasar"), "next": .null, "ok": .bool(true),
        "groups": .array([.object(["seats": .array([.number(3), .number(7)]), "share": .number(0.5)])]),
        "zero": .number(-0.0), "big": .number(9_007_199_254_740_992),
    ],
    source: .inCloud, model: "gemini-3.5-flash", createdAt: t0)

private let note = NoteDoc(
    ticketId: "TICKET01", classId: "class-1", seat: 3, sealed: Data([0xde, 0xad]), kind: .personal, source: .onDevice,
    createdAt: t0)

// MARK: - Vectors

/// The expected reading, read field by field (not through `parseReading`).
private func vectorReading(_ json: Any?, _ name: String) throws -> Reading {
    let e = try #require(json as? [String: Any], "\(name): a reading that is not an object")
    func string(_ key: String) throws -> String { try #require(e[key] as? String, "\(name): \(key)") }
    let mark = e["mark"] as? String
    #expect(mark == nil || mark == "illegible", "\(name)")
    return Reading(
        readerId: try #require(ReaderRole(rawValue: try string("readerId")), "\(name)"),
        kind: try #require(ReadingKind(rawValue: try string("kind")), "\(name)"),
        source: try #require(InferenceSource(rawValue: try string("source")), "\(name)"),
        model: try string("model"), raw: try string("raw"), illegible: mark == "illegible",
        ms: (e["ms"] as? NSNumber)?.doubleValue,
        at: try #require(e["at"] as? NSNumber, "\(name): at").doubleValue)
}

private func summary(_ r: Reading) -> String {
    "\(r.readerId.rawValue) \(r.kind.rawValue) \(r.source.rawValue) model=\(escapedScalars(r.model)) "
        + "raw=\(escapedScalars(r.raw)) illegible=\(r.illegible) ms=\(r.ms.map { "\($0)" } ?? "null") at=\(r.at)"
}

private func summary(_ parsed: (batch: ReadingBatchDoc, dropped: Int)?) -> String {
    guard let parsed else { return "null" }
    let (b, dropped) = (parsed.batch, parsed.dropped)
    let readings = b.readings.map { "box \($0.box): \(summary($0.reading))" }.joined(separator: "; ")
    return "ticketId=\(escapedScalars(b.ticketId)) seat=\(b.seat) captureId=\(escapedScalars(b.captureId)) "
        + "deviceId=\(escapedScalars(b.deviceId)) readings=[\(readings)] dropped=\(dropped)"
}

private func expectedBatch(_ json: Any?, _ name: String) throws -> String {
    if json is NSNull { return "null" }
    let e = try #require(json as? [String: Any], "\(name): expect is neither null nor an object")
    let b = try #require(e["batch"] as? [String: Any], "\(name): batch")
    let readings = try #require(b["readings"] as? [[String: Any]], "\(name): readings").map {
        BoxReading(reading: try vectorReading($0, name), box: try #require($0["box"] as? Int, "\(name): box"))
    }
    let doc = ReadingBatchDoc(
        ticketId: try #require(b["ticketId"] as? String), seat: try #require(b["seat"] as? Int),
        captureId: try #require(b["captureId"] as? String), deviceId: try #require(b["deviceId"] as? String),
        readings: readings)
    return summary((doc, try #require(e["dropped"] as? Int, "\(name): dropped")))
}

private func vectorSlip(_ c: [String: Any], _ name: String) throws -> SlipDoc {
    let data = try #require(c["slip"] as? [String: Any], "\(name): slip")
    return try #require(SlipDoc(data: data), "\(name): the slip decodes")
}

@Suite struct DocumentsTests {
    @Test func schemaMatchesWeb() throws {
        // JSONSerialization, not JSONDecoder: numbers arrive as NSNumber, the way Firestore hands them over.
        let root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL("web"))) as? [String: Any])
        let schema = try #require(root["schema"] as? [String: Any])

        let batches = try #require(schema["parseReadingBatch"] as? [[String: Any]])
        #expect(batches.count >= 15)
        for c in batches {
            let name = try #require(c["name"] as? String)
            let got = summary((c["data"] as? [String: Any]).flatMap(parseReadingBatch))
            #expect(got == (try expectedBatch(c["expect"], name)), "\(name)")
        }

        let current = try #require(schema["currentReadings"] as? [[String: Any]])
        #expect(current.count >= 2)
        for c in current {
            let name = try #require(c["name"] as? String)
            let slip = try vectorSlip(c, name)
            let docs = try #require(c["batches"] as? [[String: Any]], "\(name): batches").map { data in
                let parsed = try #require(parseReadingBatch(data), "\(name): a batch decodes")
                #expect(parsed.dropped == 0, "\(name): a batch keeps every reading")
                return parsed.batch
            }
            let got = currentReadings(slip, docs).map { "\($0.box): " + $0.readings.map(summary).joined(separator: "; ") }
            let expected = try #require(c["expect"] as? [[Any]], "\(name): expect").map { pair in
                let box = try #require(pair.first as? Int, "\(name): box")
                let readings = try #require(pair.last as? [Any], "\(name): readings").map { try vectorReading($0, name) }
                return "\(box): " + readings.map(summary).joined(separator: "; ")
            }
            #expect(got == expected, "\(name)")
        }

        let claims = try #require(schema["claimDecision"] as? [[String: Any]])
        #expect(claims.count >= 7)
        for c in claims {
            let name = try #require(c["name"] as? String)
            let got = claimDecision(
                try vectorSlip(c, name), captureId: try #require(c["captureId"] as? String),
                deviceId: try #require(c["deviceId"] as? String), now: try #require(c["now"] as? NSNumber).doubleValue)
            #expect(got.rawValue == (try #require(c["expect"] as? String)), "\(name)")
        }
    }

    // MARK: - Round trips and the shape the web reads

    @Test func classDocRoundTrips() throws {
        for doc in [classDoc, ClassDoc(name: "", grade: "", language: .en, seatCount: 1, roster: nil, createdAt: 0, demo: true)] {
            #expect(ClassDoc(data: doc.data()) == doc, "\(doc.name)")
            #expect(ClassDoc(data: try storedData(doc.data())) == doc, "\(doc.name), as the SDK hands it back")
        }
    }

    @Test func classDocWritesWebShape() {
        #expect(shape(classDoc.data()) == shape(classShape))
        var noRoster = classDoc
        noRoster.roster = nil
        var expected = classShape
        expected["roster"] = NSNull()
        #expect(shape(noRoster.data()) == shape(expected), "a class without a roster writes null")
    }

    /// The web's updateClassRoster writes only the roster, as the whole document writes it.
    @Test func classRosterUpdateWritesWebShape() {
        #expect(shape(ClassDoc.rosterUpdate(Data([0x01, 0xfe]))) == shape(["roster": Data([0x01, 0xfe])]))
        #expect(shape(ClassDoc.rosterUpdate(nil)) == shape(["roster": NSNull()]))
    }

    @Test func ticketDocRoundTrips() throws {
        for doc in [approvedTicket, draftTicket] {
            #expect(TicketDoc(data: doc.data()) == doc, "\(doc.status)")
            #expect(TicketDoc(data: try storedData(doc.data())) == doc, "\(doc.status), as the SDK hands it back")
        }
    }

    @Test func ticketDocWritesWebShape() {
        #expect(shape(approvedTicket.data()) == shape(approvedTicketShape))
        let draft = draftTicket.data()
        #expect(shape(draft["approvedAt"] as Any) == "null")
        #expect(shape(draft["generatedBy"] as Any) == "null")
        #expect(shape(draft["groupOverrides"] as Any) == "{}", "no moves is an empty map, never null")
        #expect(shape(draft["demo"] as Any) == "bool(true)")
        #expect((draft["questions"] as? [Any])?.count == 5)
    }

    @Test func slipDocRoundTrips() throws {
        for (name, doc) in [("full", slipDoc), ("fresh", freshSlip)] {
            #expect(SlipDoc(data: doc.data()) == doc, "\(name)")
            #expect(SlipDoc(data: try storedData(doc.data())) == doc, "\(name), as the SDK hands it back")
        }
    }

    @Test func slipDocWritesWebShape() {
        #expect(shape(slipDoc.data()) == shape(slipShape))
        let fresh = freshSlip.data()
        #expect(shape(fresh["claim"] as Any) == "null", "no claim is null")
        #expect(fresh["cloudRearm"] == nil, "no rearm is left out")
        #expect(
            shape(fresh["attempts"] as Any)
                == shape(["captureId": "c2", "log": [String: Any](), "exhaustedBoxes": [Any]()] as [String: Any]))
    }

    @Test func slipImagesDocRoundTrips() throws {
        var scheduled = images
        scheduled.deleteAfter = t0 + 7 * 86_400_000
        for doc in [images, scheduled] {
            #expect(SlipImagesDoc(data: doc.data()) == doc, "deleteAfter \(doc.deleteAfter.map { "\($0)" } ?? "null")")
            #expect(SlipImagesDoc(data: try storedData(doc.data())) == doc, "as the SDK hands it back")
        }
    }

    @Test func slipImagesDocWritesWebShape() {
        #expect(shape(images.data()) == shape(imagesShape))
        var scheduled = images
        scheduled.deleteAfter = t0
        #expect(shape(scheduled.data()["deleteAfter"] as Any) == "int(\(t0Int))")
    }

    @Test func readingBatchDocRoundTrips() throws {
        #expect(ReadingBatchDoc(data: batch.data()) == batch)
        #expect(ReadingBatchDoc(data: try storedData(batch.data())) == batch, "as the SDK hands it back")
        let parsed = try #require(parseReadingBatch(batch.data()))
        #expect(parsed.dropped == 0)
    }

    @Test func readingBatchDocWritesWebShape() {
        #expect(shape(batch.data()) == shape(batchShape))
    }

    @Test func deviceDocRoundTrips() throws {
        for doc in [device, DeviceDoc(kind: .webDesktop, canReadLocal: true, lastActiveAt: 0), DeviceDoc(kind: .webMobile, canReadLocal: false, lastActiveAt: 1)] {
            #expect(DeviceDoc(data: doc.data()) == doc, "\(doc.kind)")
            #expect(DeviceDoc(data: try storedData(doc.data())) == doc, "\(doc.kind), as the SDK hands it back")
        }
    }

    @Test func deviceDocWritesWebShape() {
        #expect(shape(device.data()) == shape(["kind": "ios", "canReadLocal": false, "lastActiveAt": t0Int] as [String: Any]))
        #expect(DeviceDoc(kind: .webDesktop, canReadLocal: true, lastActiveAt: t0).data()["kind"] as? String == "web_desktop")
        #expect(DeviceDoc(kind: .webMobile, canReadLocal: true, lastActiveAt: t0).data()["kind"] as? String == "web_mobile")
    }

    @Test func settingsDocRoundTrips() {
        for preference in [ImagePreference.devicesOnly, .auto, .cloud] {
            let doc = SettingsDoc(imagePreference: preference)
            #expect(SettingsDoc(data: doc.data()) == doc, "\(preference)")
        }
        #expect(SettingsDoc(data: SettingsDoc(imagePreference: nil).data()) == SettingsDoc(imagePreference: nil))
    }

    @Test func settingsDocWritesWebShape() {
        // Saved with merge: only imagePreference, never uiLanguage, and nothing at all without a preference.
        #expect(shape(SettingsDoc(imagePreference: .devicesOnly).data()) == shape(["imagePreference": "devices_only"]))
        #expect(SettingsDoc(imagePreference: nil).data().isEmpty)
        // Read partially: a document with only the other field, or an unknown preference, has none.
        #expect(SettingsDoc(data: ["uiLanguage": "es"]).imagePreference == nil)
        #expect(SettingsDoc(data: ["imagePreference": "auto", "uiLanguage": "en"]).imagePreference == .auto)
        #expect(SettingsDoc(data: ["imagePreference": "Auto"]).imagePreference == nil)
        #expect(SettingsDoc(data: ["imagePreference": NSNull()]).imagePreference == nil)
        #expect(SettingsDoc(data: [:]).imagePreference == nil)
    }

    @Test func suggestionDocRoundTrips() throws {
        for doc in [suggestion, newMisconceptionSuggestion] {
            #expect(SuggestionDoc(data: doc.data()) == doc, "\(doc.answer)")
            #expect(SuggestionDoc(data: try storedData(doc.data())) == doc, "\(doc.answer), as the SDK hands it back")
        }
    }

    @Test func suggestionDocWritesWebShape() {
        #expect(
            shape(suggestion.data())
                == shape([
                    "ticketId": "TICKET01", "question": Int64(2), "answer": "13", "misconceptionId": "m1",
                    "newMisconception": NSNull(), "status": "suggested", "source": "IN_CLOUD", "model": "gemini-3.5-flash",
                ] as [String: Any]))
        let fresh = newMisconceptionSuggestion.data()
        #expect(shape(fresh["misconceptionId"] as Any) == "null")
        #expect(
            shape(fresh["newMisconception"] as Any)
                == shape(["name": "Suma todo", "explanation": "Suma numeradores y denominadores.", "hint": "Mirá."]))
        #expect(fresh["status"] as? String == "confirmed")
    }

    @Test func planDocRoundTrips() throws {
        #expect(PlanDoc(data: plan.data()) == plan)
        #expect(PlanDoc(data: try storedData(plan.data())) == plan, "as the SDK hands it back")
    }

    @Test func planDocWritesWebShape() {
        // A safe integer goes as an integer and any other number (a fraction, −0, one past the safe integers) as a
        // double, the way the web's SDK stores a JS number.
        let expected: [String: Any] = [
            "ticketId": "TICKET01",
            "plan": [
                "summary": "Repasar", "next": NSNull(), "ok": true,
                "groups": [["seats": [Int64(3), Int64(7)], "share": 0.5] as [String: Any]],
                "zero": -0.0, "big": 9_007_199_254_740_992.0,
            ] as [String: Any],
            "source": "IN_CLOUD", "model": "gemini-3.5-flash", "createdAt": t0Int,
        ]
        #expect(shape(plan.data()) == shape(expected))
    }

    @Test func noteDocRoundTrips() throws {
        var template = note
        template.kind = .template
        template.source = .inCloud
        for doc in [note, template] {
            #expect(NoteDoc(data: doc.data()) == doc, "\(doc.kind)")
            #expect(NoteDoc(data: try storedData(doc.data())) == doc, "\(doc.kind), as the SDK hands it back")
        }
    }

    @Test func noteDocWritesWebShape() {
        #expect(
            shape(note.data())
                == shape([
                    "ticketId": "TICKET01", "classId": "class-1", "seat": Int64(3), "sealed": Data([0xde, 0xad]),
                    "kind": "personal", "source": "ON_DEVICE", "createdAt": t0Int,
                ] as [String: Any]))
    }

    // MARK: - Reading rules

    @Test func readsDoubleTimesAndInt64Counts() throws {
        var data = slipDoc.data()
        data["seat"] = 3.0
        data["boxCount"] = Int64(4)
        data["capturedAt"] = t0 + 0.25
        data["claim"] = ["deviceId": "ios-1", "until": Double(t0Int + 120_000)] as [String: Any]
        var attempts = try #require(data["attempts"] as? [String: Any])
        attempts["log"] = [
            "cloud:boxes_view": [
                "count": 1.0, "failures": Int64(0), "nextAt": t0 + 60_000.5, "exhausted": false, "lastFailure": NSNull(),
                "models": ["gemini-3.1-flash-lite"],
            ] as [String: Any]
        ]
        attempts["exhaustedBoxes"] = [2.0]
        data["attempts"] = attempts
        let slip = try #require(SlipDoc(data: data))
        #expect(slip.seat == 3)
        #expect(slip.boxCount == 4)
        #expect(slip.capturedAt == t0 + 0.25)
        #expect(slip.claim == SlipClaim(deviceId: "ios-1", until: t0 + 120_000))
        #expect(slip.attempts.log["cloud:boxes_view"]?.count == 1)
        #expect(slip.attempts.log["cloud:boxes_view"]?.nextAt == t0 + 60_000.5)
        #expect(slip.attempts.exhaustedBoxes == [2])

        // A time keeps its fraction on the way back; a whole one is an integer.
        #expect(shape(slip.data()["capturedAt"] as Any) == "double(\(t0 + 0.25))")
        #expect(shape(slip.data()["seat"] as Any) == "int(3)")

        // An integer field takes no fraction, no boolean and nothing past the web's safe integers.
        for (key, value) in [
            ("seat", 2.5), ("seat", true), ("seat", "3"), ("boxCount", Double.nan), ("seat", Int64(9_007_199_254_740_992)),
            ("seat", 9_007_199_254_740_992.0),
        ] as [(String, Any)] {
            var bad = data
            bad[key] = value
            #expect(SlipDoc(data: bad) == nil, "\(key) = \(value)")
        }
        var safe = data
        safe["seat"] = Int64(9_007_199_254_740_991)
        #expect(SlipDoc(data: safe)?.seat == 9_007_199_254_740_991)
        // A time takes any finite number, and no boolean.
        for value in [Double.nan, Double.infinity, -Double.infinity, true, "1000"] as [Any] {
            var bad = data
            bad["capturedAt"] = value
            #expect(SlipDoc(data: bad) == nil, "capturedAt = \(value)")
        }
        // A boolean field takes no number.
        var numericFlag = data
        numericFlag["sample"] = Int64(0)
        #expect(SlipDoc(data: numericFlag) == nil, "sample = 0")
        numericFlag["sample"] = false
        numericFlag["cropFlags"] = [Int64(1), Int64(0), Int64(0), Int64(0)]
        #expect(SlipDoc(data: numericFlag) == nil, "cropFlags of numbers")
    }

    @Test func readsSlipWithoutCloudRearm() throws {
        var data = slipDoc.data()
        data["cloudRearm"] = nil
        #expect(SlipDoc(data: data)?.cloudRearm == nil, "absent, as in the slips from before the rearm")
        data["cloudRearm"] = NSNull()
        #expect(SlipDoc(data: data)?.cloudRearm == nil, "null")
        // A rearm that does not hold up falls back to absent, and the slip still reads.
        for bad in [
            "x", ["keys": [String: Any]()], ["captureId": "c2", "keys": ["k": ["count": -1.5, "nextAt": t0]]] as [String: Any],
            ["captureId": "c2", "keys": ["k": ["count": Int64(1)]]] as [String: Any], ["captureId": "c2", "keys": "x"],
        ] as [Any] {
            data["cloudRearm"] = bad
            let slip = try #require(SlipDoc(data: data), "cloudRearm = \(bad)")
            #expect(slip.cloudRearm == nil, "cloudRearm = \(bad)")
            #expect(slip.attempts == slipDoc.attempts, "cloudRearm = \(bad)")
        }
    }

    @Test func storedAttemptsFallBackToEmpty() throws {
        let empty = SlipAttempts(captureId: "c2", log: [:], exhaustedBoxes: [])
        let good = try #require(slipShape["attempts"] as? [String: Any])

        // Absent, not an object, or of another capture: the log and the boxes are empty, of this capture.
        var other = good
        other["captureId"] = "c1"
        var noCapture = good
        noCapture["captureId"] = nil
        for (name, value) in [("absent", nil), ("null", NSNull()), ("a string", "x"), ("another capture", other), ("no captureId", noCapture)] as [(String, Any?)] {
            var data = slipDoc.data()
            data["attempts"] = value
            #expect(SlipDoc(data: data)?.attempts == empty, "\(name)")
        }
        // Composed and decomposed é are two captures, as for the web's !==.
        var composed = slipDoc.data()
        composed["captureId"] = "caf\u{E9}"
        var decomposed = good
        decomposed["captureId"] = "cafe\u{301}"
        composed["attempts"] = decomposed
        #expect(SlipDoc(data: composed)?.attempts == SlipAttempts(captureId: "caf\u{E9}", log: [:], exhaustedBoxes: []))

        // A log entry whose count or failures is negative, fractional, not finite, a boolean or past the safe integers
        // is left out (R2a), so Retry.swift never sees such a count; the log's other entries and the boxes stay, as the
        // web's reader keeps every entry (ledger 129 (3)).
        let log = try #require(good["log"] as? [String: Any])
        let entry = try #require(log["cloud:boxes_view"] as? [String: Any])
        let arbiterOnly = slipDoc.attempts.log.filter { $0.key == "cloud:arbiter#2" }
        #expect(arbiterOnly.count == 1)
        for field in ["count", "failures"] {
            for value in [Int64(-1), -1.0, 0.5, Double.nan, Double.infinity, true, Int64.max, NSNull(), "1"] as [Any] {
                var bad = entry
                bad[field] = value
                var badLog = log
                badLog["cloud:boxes_view"] = bad
                var attempts = good
                attempts["log"] = badLog
                var data = slipDoc.data()
                data["attempts"] = attempts
                let slip = try #require(SlipDoc(data: data), "\(field) = \(value)")
                #expect(
                    slip.attempts == SlipAttempts(captureId: "c2", log: arbiterOnly, exhaustedBoxes: [2]),
                    "\(field) = \(value)")
            }
        }
        // So is an entry with any other field that does not hold up, or that is not a map; a log that is not a map is
        // empty.
        for (field, value) in [
            ("nextAt", Double.nan), ("nextAt", nil), ("exhausted", Int64(1)), ("lastFailure", Int64(1)), ("lastFailure", nil),
            ("models", "x"), ("models", [Int64(1)]),
        ] as [(String, Any?)] {
            var bad = entry
            bad[field] = value
            var badLog = log
            badLog["cloud:boxes_view"] = bad
            var attempts = good
            attempts["log"] = badLog
            var data = slipDoc.data()
            data["attempts"] = attempts
            #expect(SlipDoc(data: data)?.attempts.log == arbiterOnly, "\(field) = \(value.map { "\($0)" } ?? "absent")")
        }
        for value in ["x", Int64(1), NSNull()] as [Any] {
            var badLog = log
            badLog["cloud:boxes_view"] = value
            var attempts = good
            attempts["log"] = badLog
            var data = slipDoc.data()
            data["attempts"] = attempts
            #expect(SlipDoc(data: data)?.attempts.log == arbiterOnly, "entry = \(value)")
        }
        for value in ["x", NSNull(), [Any]()] as [Any] {
            var attempts = good
            attempts["log"] = value
            var data = slipDoc.data()
            data["attempts"] = attempts
            #expect(SlipDoc(data: data)?.attempts == SlipAttempts(captureId: "c2", log: [:], exhaustedBoxes: [2]), "log = \(value)")
        }
        // Boxes that are not a list of integers are empty; the log stays.
        for value in ["x", [0.5], [true], NSNull()] as [Any] {
            var attempts = good
            attempts["exhaustedBoxes"] = value
            var data = slipDoc.data()
            data["attempts"] = attempts
            let slip = try #require(SlipDoc(data: data))
            #expect(slip.attempts.exhaustedBoxes == [], "exhaustedBoxes = \(value)")
            #expect(slip.attempts.log == slipDoc.attempts.log, "exhaustedBoxes = \(value)")
        }
    }

    /// Core review M3: a class's seatCount is read only within the web's roster limit, 0…99 (classNew: "From 1 to
    /// 99"), so no screen builds `1...seatCount` from a corrupt class; outside it the class does not read.
    @Test func classSeatCountStaysWithinTheRosterLimit() {
        for count in [Int64(-1), 100, 1_000_000, 9_007_199_254_740_991] {
            var data = classDoc.data()
            data["seatCount"] = count
            #expect(ClassDoc(data: data) == nil, "seatCount \(count)")
        }
        for count in [0, 1, 28, 99] {
            var data = classDoc.data()
            data["seatCount"] = Int64(count)
            #expect(ClassDoc(data: data)?.seatCount == count, "seatCount \(count)")
        }
    }

    @Test func slipBoxCountStaysWithinTheLayout() {
        for count in [0, -1, SlipLayout.t1.maxBoxes + 1, 100] {
            var data = slipDoc.data()
            data["boxCount"] = Int64(count)
            #expect(SlipDoc(data: data) == nil, "boxCount \(count)")
        }
        for count in 1...SlipLayout.t1.maxBoxes {
            var data = slipDoc.data()
            data["boxCount"] = Int64(count)
            #expect(SlipDoc(data: data)?.boxCount == count, "boxCount \(count)")
        }
    }

    @Test func ticketHasFourOrFiveQuestions() {
        for count in [0, 1, 3, 6] {
            var data = approvedTicket.data()
            data["questions"] = content(questions: 6).questions.prefix(count).map { q in
                questionShape(Int64(q.n), q.prompt, q.type.rawValue, q.key, q.acceptEquivalentFractions)
            }
            #expect(TicketDoc(data: data) == nil, "\(count) questions")
        }
        for count in [4, 5] {
            var doc = approvedTicket
            doc.content = content(questions: count)
            #expect(TicketDoc(data: doc.data()) == doc, "\(count) questions")
        }
        var otherLayout = approvedTicket.data()
        otherLayout["layoutId"] = "T2"
        #expect(TicketDoc(data: otherLayout) == nil, "layout T2")
    }

    @Test func requiredFieldsMissingOrMistypedGiveNil() {
        struct Case {
            let name: String
            let data: [String: Any]
            let decodes: ([String: Any]) -> Bool
            /// The fields that may be left out or hold another type without the document failing.
            var lenient: Set<String> = []
        }
        let cases = [
            Case(name: "ClassDoc", data: classDoc.data(), decodes: { ClassDoc(data: $0) != nil }),
            Case(
                name: "TicketDoc", data: approvedTicket.data(), decodes: { TicketDoc(data: $0) != nil },
                lenient: ["groupOverrides"]),
            Case(
                name: "SlipDoc", data: slipDoc.data(), decodes: { SlipDoc(data: $0) != nil },
                lenient: ["attempts", "cloudRearm"]),
            Case(name: "SlipImagesDoc", data: { var d = images; d.deleteAfter = t0; return d.data() }(), decodes: { SlipImagesDoc(data: $0) != nil }),
            Case(name: "ReadingBatchDoc", data: batch.data(), decodes: { ReadingBatchDoc(data: $0) != nil }),
            Case(name: "DeviceDoc", data: device.data(), decodes: { DeviceDoc(data: $0) != nil }),
            Case(name: "SuggestionDoc", data: suggestion.data(), decodes: { SuggestionDoc(data: $0) != nil }),
            Case(name: "SuggestionDoc (new)", data: newMisconceptionSuggestion.data(), decodes: { SuggestionDoc(data: $0) != nil }),
            Case(name: "PlanDoc", data: plan.data(), decodes: { PlanDoc(data: $0) != nil }),
            Case(name: "NoteDoc", data: note.data(), decodes: { NoteDoc(data: $0) != nil }),
        ]
        for c in cases {
            #expect(c.decodes(c.data), "\(c.name)")
            for key in c.data.keys.sorted() {
                var without = c.data
                without[key] = nil
                #expect(c.decodes(without) == c.lenient.contains(key), "\(c.name) without \(key)")
                var mistyped = c.data
                // A null field may hold a string (misconceptionId): a list of numbers is no field's type.
                mistyped[key] = c.data[key] is String ? Int64(1) : c.data[key] is NSNull ? [Int64(1)] : "x"
                #expect(c.decodes(mistyped) == c.lenient.contains(key), "\(c.name) with a mistyped \(key)")
            }
        }
    }

    @Test func nestedFieldsMissingOrMistypedGiveNil() throws {
        /// Each field of `data[key]` (an object, or the first object of a list) left out and mistyped.
        func check(_ name: String, _ data: [String: Any], _ key: String, decodes: ([String: Any]) -> Bool) throws {
            let inList = data[key] is [Any]
            let object = try #require((inList ? (data[key] as? [Any])?.first : data[key]) as? [String: Any], "\(name).\(key)")
            func with(_ change: ([String: Any]) -> [String: Any]) -> [String: Any] {
                var out = data
                if inList, var list = data[key] as? [Any] {
                    list[0] = change(object)
                    out[key] = list
                } else {
                    out[key] = change(object)
                }
                return out
            }
            for field in object.keys.sorted() {
                #expect(!decodes(with { var o = $0; o[field] = nil; return o }), "\(name).\(key) without \(field)")
                let wrong: Any = object[field] is String ? Int64(1) : "x"
                #expect(!decodes(with { var o = $0; o[field] = wrong; return o }), "\(name).\(key) with a mistyped \(field)")
            }
        }
        let ticket = { (d: [String: Any]) in TicketDoc(data: d) != nil }
        for key in ["questions", "misconceptions", "errorMap", "generatedBy"] {
            try check("TicketDoc", approvedTicket.data(), key, decodes: ticket)
        }
        try check("SlipDoc", slipDoc.data(), "claim", decodes: { SlipDoc(data: $0) != nil })
        try check("SuggestionDoc", newMisconceptionSuggestion.data(), "newMisconception", decodes: { SuggestionDoc(data: $0) != nil })

        // A value outside the ones the web declares is a wrong type.
        for (key, value) in [("language", "fr"), ("status", "archived"), ("demo", NSNull())] as [(String, Any)] {
            var data = approvedTicket.data()
            data[key] = value
            #expect(TicketDoc(data: data) == nil, "TicketDoc \(key) = \(value)")
        }
        var generated = approvedTicket.data()
        generated["generatedBy"] = ["source": "ON_DEVICE", "model": "gemini-nano"]
        #expect(TicketDoc(data: generated) == nil, "generatedBy is IN_CLOUD or RECORDED")
        var question = approvedTicket.data()
        question["questions"] = [questionShape(1, "?", "number", "1", false)] + Array(repeating: questionShape(2, "?", "integer", "1", false), count: 3)
        #expect(TicketDoc(data: question) == nil, "an unknown answer type")
        var fit = slipDoc.data()
        fit["boxFit"] = ["box", "edges", "box", "box"]
        #expect(SlipDoc(data: fit) == nil, "boxFit is box or slip")
        for source in ["ON_DEVICE", "RECORDED", "TEACHER"] {
            var p = plan.data()
            p["source"] = source
            #expect(PlanDoc(data: p) == nil, "a plan is IN_CLOUD, not \(source)")
            var s = suggestion.data()
            s["source"] = source
            #expect(SuggestionDoc(data: s) == nil, "a suggestion is IN_CLOUD, not \(source)")
        }
        for source in ["RECORDED", "TEACHER"] {
            var n = note.data()
            n["source"] = source
            #expect(NoteDoc(data: n) == nil, "a note is ON_DEVICE or IN_CLOUD, not \(source)")
        }
        var kind = device.data()
        kind["kind"] = "android"
        #expect(DeviceDoc(data: kind) == nil, "an unknown device kind")
        var notJSON = plan.data()
        notJSON["plan"] = ["image": Data([1])]
        #expect(PlanDoc(data: notJSON) == nil, "a plan holds only JSON values")
        var imageData = images.data()
        imageData["boxes"] = [Data([6]), "x"] as [Any]
        #expect(SlipImagesDoc(data: imageData) == nil, "a box image that is not bytes")
    }

    @Test func ignoresUnknownFields() throws {
        func extra(_ data: [String: Any]) -> [String: Any] {
            var out = data
            out["extra"] = "x"
            out["uiLanguage"] = "es"
            return out
        }
        var slipData = extra(slipDoc.data())
        var claim = try #require(slipData["claim"] as? [String: Any])
        claim["extra"] = Int64(1)
        slipData["claim"] = claim
        var batchData = extra(batch.data())
        var readings = try #require(batchData["readings"] as? [[String: Any]])
        readings[0]["extra"] = "y"
        batchData["readings"] = readings

        #expect(ClassDoc(data: extra(classDoc.data())) == classDoc)
        #expect(TicketDoc(data: extra(approvedTicket.data())) == approvedTicket)
        #expect(SlipDoc(data: slipData) == slipDoc)
        #expect(SlipImagesDoc(data: extra(images.data())) == images)
        #expect(ReadingBatchDoc(data: batchData) == batch)
        #expect(DeviceDoc(data: extra(device.data())) == device)
        #expect(SettingsDoc(data: extra(SettingsDoc(imagePreference: .cloud).data())) == SettingsDoc(imagePreference: .cloud))
        #expect(SuggestionDoc(data: extra(suggestion.data())) == suggestion)
        #expect(PlanDoc(data: extra(plan.data())) == plan)
        #expect(NoteDoc(data: extra(note.data())) == note)
        // ... and never writes them.
        #expect(SlipDoc(data: slipData)?.data()["extra"] == nil)
        #expect(shape(try #require(SlipDoc(data: slipData)).data()) == shape(slipShape))
    }

    @Test func readingWithoutMarkHasNoMarkKey() throws {
        let readings = try #require(batch.data()["readings"] as? [[String: Any]])
        #expect(readings[0]["mark"] == nil, "a reading without mark leaves it out, never null")
        #expect(readings[0]["ms"] is Double, "ms is a double, even a whole one")
        #expect(readings[1]["mark"] as? String == "illegible")
        #expect(readings[1]["ms"] == nil, "no ms is left out, never null")
    }

    @Test func ticketContentIsFlattened() throws {
        let data = approvedTicket.data()
        #expect(data["content"] == nil)
        for key in ["topic", "grade", "language", "questions", "misconceptions", "errorMap"] {
            #expect(data[key] != nil, "\(key) at the top of the document")
        }
        // A ticket as the web writes it: TicketContent's fields next to the others.
        let ticket = try #require(TicketDoc(data: approvedTicketShape))
        #expect(ticket.content == content())
        #expect(ticket.content.language == .es)
    }

    @Test func groupOverridesIgnoreNullAndInvalidEntries() throws {
        // diagnose counts a null or absent `overrides` as {} and ignores invalid moves.
        for value in [nil, NSNull(), "x", [Any]()] as [Any?] {
            var data = approvedTicket.data()
            data["groupOverrides"] = value
            #expect(TicketDoc(data: data)?.groupOverrides == [:], "groupOverrides = \(value.map { "\($0)" } ?? "absent")")
        }
        var data = approvedTicket.data()
        data["groupOverrides"] = [
            "3": "ready", "4": "m:m1", "5": "nope", "6": Int64(1), "x": "ready", "07": "ready", "+8": "ready", "9.0": "close_look",
        ] as [String: Any]
        let ticket = try #require(TicketDoc(data: data))
        #expect(ticket.groupOverrides == [3: .ready, 4: .misconception("m1")])
    }

    // MARK: - Schema functions

    @Test func slipIdJoinsTicketAndSeat() {
        #expect(slipId(ticketId: "TICKET01", seat: 3) == "TICKET01-3")
        #expect(slipId(ticketId: "AB", seat: 12) == "AB-12")
    }

    @Test func claimsAndCurrentReadingsCompareCodeUnits() {
        var slip = freshSlip
        slip.captureId = "caf\u{E9}"
        #expect(claimDecision(slip, captureId: "cafe\u{301}", deviceId: "me", now: 0) == .stale)
        #expect(claimDecision(slip, captureId: "caf\u{E9}", deviceId: "me", now: 0) == .claim)
        slip.claim = SlipClaim(deviceId: "d\u{E9}", until: 10)
        #expect(claimDecision(slip, captureId: "caf\u{E9}", deviceId: "de\u{301}", now: 0) == .taken)
        #expect(claimDecision(slip, captureId: "caf\u{E9}", deviceId: "d\u{E9}", now: 0) == .claim)

        let reading = Reading(readerId: .cloudBoxesView, kind: .boxesView, source: .inCloud, model: "m", raw: "1", at: 1)
        let mine = ReadingBatchDoc(
            ticketId: "TICKET01", seat: 3, captureId: "caf\u{E9}", deviceId: "d", readings: [BoxReading(reading: reading, box: 2)])
        var decomposed = mine
        decomposed.captureId = "cafe\u{301}"
        let got = currentReadings(slip, [decomposed, mine])
        #expect(got.map { $0.box } == [2])
        #expect(got.first?.readings == [reading])
    }

    @Test func captureDocsBuildsTheCaptureDocuments() throws {
        var other = images
        other.ticketId = "OTHER001"
        other.seat = 9
        other.captureId = "c0"
        other.deleteAfter = t0
        let docs = try captureDocs(slip: slipDoc, images: other)
        #expect(docs.id == "TICKET01-3")
        var expectedSlip = slipDoc
        expectedSlip.claim = nil
        expectedSlip.attempts = SlipAttempts(captureId: "c2", log: [:], exhaustedBoxes: [])
        #expect(docs.slip == expectedSlip)
        #expect(docs.images == images)
    }

    @Test func captureDocsRejectsMissingBoxImage() {
        for count in [0, 3, 5] {
            var short = images
            short.boxes = Array(repeating: Data([1]), count: count)
            #expect(throws: CaptureDocsError.boxImageCount(images: count, boxes: 4), "\(count) images") {
                try captureDocs(slip: slipDoc, images: short)
            }
        }
    }

    @Test func captureDocsRejectsOversizedImages() throws {
        func sized(_ total: Int) -> SlipImagesDoc {
            var doc = images
            doc.boxesView = Data(count: total - 5)
            doc.boxesViewReversed = Data(count: 1)
            doc.boxes = Array(repeating: Data(count: 1), count: 4)
            return doc
        }
        #expect(slipImagesMaxBytes == 1_000_000)
        #expect(throws: CaptureDocsError.imagesTooLarge(bytes: slipImagesMaxBytes + 1)) {
            try captureDocs(slip: slipDoc, images: sized(slipImagesMaxBytes + 1))
        }
        #expect(try captureDocs(slip: slipDoc, images: sized(slipImagesMaxBytes)).images.boxesView.count == slipImagesMaxBytes - 5)
    }

    @Test func localReaderActiveIncludesTheBoundary() {
        let now = t0
        let day = 86_400_000.0
        #expect(localReaderActiveWithin24h([DeviceDoc(kind: .webDesktop, canReadLocal: true, lastActiveAt: now - day)], now: now))
        #expect(!localReaderActiveWithin24h([DeviceDoc(kind: .webDesktop, canReadLocal: true, lastActiveAt: now - day - 1)], now: now))
        #expect(!localReaderActiveWithin24h([DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: now)], now: now))
        #expect(!localReaderActiveWithin24h([], now: now))
        #expect(
            localReaderActiveWithin24h(
                [
                    DeviceDoc(kind: .ios, canReadLocal: false, lastActiveAt: now),
                    DeviceDoc(kind: .webMobile, canReadLocal: true, lastActiveAt: now + 5),
                ], now: now))
    }
}
