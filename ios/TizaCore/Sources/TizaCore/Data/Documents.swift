import Foundation

// Port of the documents of web/src/data/schema.ts, all under `users/{uid}/`, with the web's field names. Each one reads
// the [String: Any] that the Firebase SDK hands over and writes one that the web's readers take. A field the web
// declares `T | null` is written as NSNull without a value, and one it declares optional (`?`) is left out. A field
// this port does not know is ignored on reading and never written. A document that lacks a field, or holds one of
// another type, does not read (nil), except where a reader says otherwise. How each kind of value is read and written
// is in FirestoreValues.swift.

/// A Firestore document of the web's schema.
public protocol FirestoreDocument: Sendable {
    /// nil if a field is missing or of another type.
    init?(data: [String: Any])
    /// The fields as the web writes them.
    func data() -> [String: Any]
}

private let classLanguages: [ClassLanguage] = [.es, .en]
private let answerTypes: [AnswerType] = [.integer, .decimal, .fraction, .percent, .choice, .word]
/// The web's QUESTIONS_PER_TICKET; within `SlipLayout.t1.maxBoxes`, so a ticket's question count is a valid boxCount.
private let questionsPerTicket = 4...5
/// The seats a class may have: the web's roster limit ("From 1 to 99", classNew), and 0 for a class without students.
private let seatCounts = 0...99

// MARK: - Classes

/// `classes/{auto id}`. Its `seatCount` reads only within 0…99 (the web's roster limit): a class outside it does not
/// read, so no screen builds `1...seatCount` from a corrupt one.
public struct ClassDoc: FirestoreDocument, Equatable {
    public var name: String
    public var grade: String
    public var language: ClassLanguage
    public var seatCount: Int
    /// The roster (seat ↔ name), sealed with the class key.
    public var roster: Data?
    public var createdAt: Double
    public var demo: Bool

    public init(
        name: String, grade: String, language: ClassLanguage, seatCount: Int, roster: Data?, createdAt: Double, demo: Bool
    ) {
        self.name = name
        self.grade = grade
        self.language = language
        self.seatCount = seatCount
        self.roster = roster
        self.createdAt = createdAt
        self.demo = demo
    }

    public init?(data: [String: Any]) {
        guard let name = stringField(data["name"]), let grade = stringField(data["grade"]),
            let language = caseField(data["language"], of: classLanguages),
            let seatCount = integerField(data["seatCount"]), seatCounts.contains(seatCount),
            let roster = nullableField(data["roster"], bytesField),
            let createdAt = timeField(data["createdAt"]), let demo = boolField(data["demo"])
        else { return nil }
        self.init(
            name: name, grade: grade, language: language, seatCount: seatCount, roster: roster, createdAt: createdAt,
            demo: demo)
    }

    public func data() -> [String: Any] {
        [
            "name": name, "grade": grade, "language": language.rawValue, "seatCount": storedInteger(seatCount),
            "roster": storedNullable(roster) { $0 }, "createdAt": storedNumber(createdAt), "demo": demo,
        ]
    }

    /// The fields of the web's updateClassRoster: only `roster`, as `data()` writes it.
    public static func rosterUpdate(_ roster: Data?) -> [String: Any] {
        ["roster": storedNullable(roster) { $0 }]
    }
}

// MARK: - Tickets

public enum TicketStatus: String, Sendable {
    case draft, approved
}

/// Who wrote the ticket: `IN_CLOUD` or `RECORDED`, and the model.
public struct GeneratedBy: Equatable, Sendable {
    public var source: InferenceSource
    public var model: String

    public init(source: InferenceSource, model: String) {
        self.source = source
        self.model = model
    }

    init?(field value: Any?) {
        guard let object = objectField(value),
            let source = caseField(object["source"], of: [InferenceSource.inCloud, .recorded]),
            let model = stringField(object["model"])
        else { return nil }
        self.init(source: source, model: model)
    }

    func data() -> [String: Any] {
        ["source": source.rawValue, "model": model]
    }
}

/// `tickets/{ticketId}`, the 8 characters of the QR. In Firestore `content`'s fields go at the top of the document, as
/// the web's `TicketDoc extends TicketContent`. A ticket reads only with 4 or 5 questions and layout `T1`: its
/// question count is the boxCount of its slips, which imaging takes only within `SlipLayout.t1.maxBoxes`.
public struct TicketDoc: FirestoreDocument, Equatable {
    public var content: TicketContent
    public var classId: String
    public var status: TicketStatus
    public var layoutId: String
    public var createdAt: Double
    public var approvedAt: Double?
    public var generatedBy: GeneratedBy?
    /// Seat → the group the teacher moved the student to. In Firestore the keys are the seats as text.
    public var groupOverrides: [Int: GroupKey]
    public var demo: Bool

    public init(
        content: TicketContent, classId: String, status: TicketStatus, layoutId: String, createdAt: Double,
        approvedAt: Double?, generatedBy: GeneratedBy?, groupOverrides: [Int: GroupKey], demo: Bool
    ) {
        self.content = content
        self.classId = classId
        self.status = status
        self.layoutId = layoutId
        self.createdAt = createdAt
        self.approvedAt = approvedAt
        self.generatedBy = generatedBy
        self.groupOverrides = groupOverrides
        self.demo = demo
    }

    /// `groupOverrides` reads as diagnose takes it: null, absent or not a map is no moves, and an entry whose key is
    /// not a seat as the web spells it (`String(seat)`) or whose value is not a group is ignored, like an invalid move.
    public init?(data: [String: Any]) {
        guard let content = ticketContentField(data), let classId = stringField(data["classId"]),
            let status = caseField(data["status"], of: [TicketStatus.draft, .approved]),
            let layoutId = stringField(data["layoutId"]), codeUnitEqual(layoutId, SlipLayout.t1.id),
            let createdAt = timeField(data["createdAt"]), let approvedAt = nullableField(data["approvedAt"], timeField),
            let generatedBy = nullableField(data["generatedBy"], GeneratedBy.init(field:)),
            let demo = boolField(data["demo"])
        else { return nil }
        self.init(
            content: content, classId: classId, status: status, layoutId: layoutId, createdAt: createdAt,
            approvedAt: approvedAt, generatedBy: generatedBy, groupOverrides: groupOverridesField(data["groupOverrides"]),
            demo: demo)
    }

    public func data() -> [String: Any] {
        var data: [String: Any] = [
            "topic": content.topic, "grade": content.grade, "language": content.language.rawValue,
            "questions": content.questions.map(questionData),
            "misconceptions": content.misconceptions.map(misconceptionData),
            "errorMap": content.errorMap.map(errorMapEntryData),
        ]
        data["classId"] = classId
        data["status"] = status.rawValue
        data["layoutId"] = layoutId
        data["createdAt"] = storedNumber(createdAt)
        data["approvedAt"] = storedNullable(approvedAt, storedNumber)
        data["generatedBy"] = storedNullable(generatedBy) { $0.data() }
        data["groupOverrides"] = Dictionary(
            uniqueKeysWithValues: groupOverrides.map { (String($0.key), $0.value.rawValue) })
        data["demo"] = demo
        return data
    }
}

private func ticketContentField(_ data: [String: Any]) -> TicketContent? {
    guard let topic = stringField(data["topic"]), let grade = stringField(data["grade"]),
        let language = caseField(data["language"], of: classLanguages),
        let questions = arrayField(data["questions"], questionField), questionsPerTicket.contains(questions.count),
        let misconceptions = arrayField(data["misconceptions"], misconceptionField),
        let errorMap = arrayField(data["errorMap"], errorMapEntryField)
    else { return nil }
    return TicketContent(
        topic: topic, grade: grade, language: language, questions: questions, misconceptions: misconceptions,
        errorMap: errorMap)
}

private func questionField(_ value: Any?) -> Question? {
    guard let object = objectField(value), let n = integerField(object["n"]), let prompt = stringField(object["prompt"]),
        let type = caseField(object["type"], of: answerTypes), let key = stringField(object["key"]),
        let accept = boolField(object["acceptEquivalentFractions"])
    else { return nil }
    return Question(n: n, prompt: prompt, type: type, key: key, acceptEquivalentFractions: accept)
}

private func questionData(_ q: Question) -> [String: Any] {
    [
        "n": storedInteger(q.n), "prompt": q.prompt, "type": q.type.rawValue, "key": q.key,
        "acceptEquivalentFractions": q.acceptEquivalentFractions,
    ]
}

private func misconceptionField(_ value: Any?) -> Misconception? {
    guard let object = objectField(value), let id = stringField(object["id"]), let name = stringField(object["name"]),
        let explanation = stringField(object["explanation"]), let hint = stringField(object["hint"])
    else { return nil }
    return Misconception(id: id, name: name, explanation: explanation, hint: hint)
}

func misconceptionData(_ m: Misconception) -> [String: Any] {
    ["id": m.id, "name": m.name, "explanation": m.explanation, "hint": m.hint]
}

private func errorMapEntryField(_ value: Any?) -> ErrorMapEntry? {
    guard let object = objectField(value), let question = integerField(object["question"]),
        let answer = stringField(object["answer"]), let misconceptionId = stringField(object["misconceptionId"])
    else { return nil }
    return ErrorMapEntry(question: question, answer: answer, misconceptionId: misconceptionId)
}

private func errorMapEntryData(_ e: ErrorMapEntry) -> [String: Any] {
    ["question": storedInteger(e.question), "answer": e.answer, "misconceptionId": e.misconceptionId]
}

private func groupOverridesField(_ value: Any?) -> [Int: GroupKey] {
    guard let object = objectField(value) else { return [:] }
    var moves: [Int: GroupKey] = [:]
    for (key, value) in object {
        guard let seat = Int(key), codeUnitEqual(String(seat), key), let raw = stringField(value),
            let group = GroupKey(rawValue: raw)
        else { continue }
        moves[seat] = group
    }
    return moves
}

// MARK: - Slips

/// Who is reading the slip, and until when (epoch ms).
public struct SlipClaim: Equatable, Sendable {
    public var deviceId: String
    public var until: Double

    public init(deviceId: String, until: Double) {
        self.deviceId = deviceId
        self.until = until
    }

    init?(field value: Any?) {
        guard let object = objectField(value), let deviceId = stringField(object["deviceId"]),
            let until = timeField(object["until"])
        else { return nil }
        self.init(deviceId: deviceId, until: until)
    }

    /// The `claim` field.
    public func data() -> [String: Any] {
        ["deviceId": deviceId, "until": storedNumber(until)]
    }
}

/// The attempt log of the capture `captureId` and the boxes the engine found exhausted.
public struct SlipAttempts: Equatable, Sendable {
    public var captureId: String
    public var log: AttemptLog
    public var exhaustedBoxes: [Int]

    public init(captureId: String, log: AttemptLog, exhaustedBoxes: [Int]) {
        self.captureId = captureId
        self.log = log
        self.exhaustedBoxes = exhaustedBoxes
    }

    /// The `attempts` field of a slip of the capture `captureId`, as the web's storedAttempts reads it: empty, of this
    /// capture, if it is absent, not a map or of another capture; and within it a log that is not a map, or a box list
    /// that does not hold up, is empty. A log entry holds up with a count and failures that are non-negative integers
    /// (so Retry.swift never sees a negative count), a finite `nextAt`, `exhausted`, `lastFailure` (a string or null)
    /// and `models`; one that does not is left out and the others stay, as the web's reader keeps every entry.
    init(field value: Any?, captureId: String) {
        guard let object = objectField(value), let stored = stringField(object["captureId"]),
            codeUnitEqual(stored, captureId)
        else {
            self.init(captureId: captureId, log: [:], exhaustedBoxes: [])
            return
        }
        self.init(
            captureId: captureId, log: attemptLogField(object["log"]) ?? [:],
            exhaustedBoxes: arrayField(object["exhaustedBoxes"], integerField) ?? [])
    }

    /// The `attempts` field.
    public func data() -> [String: Any] {
        [
            "captureId": captureId, "log": log.mapValues(roleAttemptsData),
            "exhaustedBoxes": exhaustedBoxes.map(storedInteger),
        ]
    }
}

private func attemptLogField(_ value: Any?) -> AttemptLog? {
    guard let object = objectField(value) else { return nil }
    var log: AttemptLog = [:]
    for (key, value) in object {
        guard let attempts = roleAttemptsField(value) else { continue }
        log[key] = attempts
    }
    return log
}

private func roleAttemptsField(_ value: Any?) -> RoleAttempts? {
    guard let object = objectField(value), let count = integerField(object["count"]), count >= 0,
        let failures = integerField(object["failures"]), failures >= 0, let nextAt = timeField(object["nextAt"]),
        let exhausted = boolField(object["exhausted"]),
        let lastFailure = nullableField(object["lastFailure"], stringField),
        let models = arrayField(object["models"], stringField)
    else { return nil }
    return RoleAttempts(
        count: count, failures: failures, nextAt: nextAt, exhausted: exhausted, lastFailure: lastFailure, models: models)
}

private func roleAttemptsData(_ a: RoleAttempts) -> [String: Any] {
    [
        "count": storedInteger(a.count), "failures": storedInteger(a.failures), "nextAt": storedNumber(a.nextAt),
        "exhausted": a.exhausted, "lastFailure": storedNullable(a.lastFailure) { $0 }, "models": a.models,
    ]
}

/// How an exhausted cloud key stood when the teacher asked to read in the cloud now.
public struct RearmKey: Equatable, Sendable {
    public var count: Int
    public var nextAt: Double

    public init(count: Int, nextAt: Double) {
        self.count = count
        self.nextAt = nextAt
    }
}

/// The last "Read now in the cloud" of the slip (web/src/reading/rearm.ts): the exhausted cloud keys of the capture
/// `captureId` at the time of the request.
public struct CloudRearm: Equatable, Sendable {
    public var captureId: String
    public var keys: [String: RearmKey]

    public init(captureId: String, keys: [String: RearmKey]) {
        self.captureId = captureId
        self.keys = keys
    }

    /// nil (absent) if it is absent, null or does not hold up.
    init?(field value: Any?) {
        guard let object = objectField(value), let captureId = stringField(object["captureId"]),
            let keyObjects = objectField(object["keys"])
        else { return nil }
        var keys: [String: RearmKey] = [:]
        for (key, value) in keyObjects {
            guard let entry = objectField(value), let count = integerField(entry["count"]),
                let nextAt = timeField(entry["nextAt"])
            else { return nil }
            keys[key] = RearmKey(count: count, nextAt: nextAt)
        }
        self.init(captureId: captureId, keys: keys)
    }

    /// The `cloudRearm` field.
    public func data() -> [String: Any] {
        [
            "captureId": captureId,
            "keys": keys.mapValues { ["count": storedInteger($0.count), "nextAt": storedNumber($0.nextAt)] },
        ]
    }
}

/// `slips/{slipId}`. A slip reads only with a boxCount in `1...SlipLayout.t1.maxBoxes`, which imaging requires.
/// `attempts` and `cloudRearm` never keep it from reading: see their readers.
public struct SlipDoc: FirestoreDocument, Equatable {
    public var ticketId: String
    public var seat: Int
    public var captureId: String
    public var capturedAt: Double
    /// The deviceId.
    public var capturedBy: String
    public var boxCount: Int
    public var refined: Bool
    public var cropFlags: [Bool]
    public var boxFit: [BoxFit]
    /// Captured with "Use sample photos".
    public var sample: Bool
    public var claim: SlipClaim?
    public var attempts: SlipAttempts
    /// Absent in the slips from before the rearm.
    public var cloudRearm: CloudRearm?

    public init(
        ticketId: String, seat: Int, captureId: String, capturedAt: Double, capturedBy: String, boxCount: Int,
        refined: Bool, cropFlags: [Bool], boxFit: [BoxFit], sample: Bool, claim: SlipClaim?, attempts: SlipAttempts,
        cloudRearm: CloudRearm? = nil
    ) {
        self.ticketId = ticketId
        self.seat = seat
        self.captureId = captureId
        self.capturedAt = capturedAt
        self.capturedBy = capturedBy
        self.boxCount = boxCount
        self.refined = refined
        self.cropFlags = cropFlags
        self.boxFit = boxFit
        self.sample = sample
        self.claim = claim
        self.attempts = attempts
        self.cloudRearm = cloudRearm
    }

    public init?(data: [String: Any]) {
        guard let ticketId = stringField(data["ticketId"]), let seat = integerField(data["seat"]),
            let captureId = stringField(data["captureId"]), let capturedAt = timeField(data["capturedAt"]),
            let capturedBy = stringField(data["capturedBy"]), let boxCount = integerField(data["boxCount"]),
            (1...SlipLayout.t1.maxBoxes).contains(boxCount), let refined = boolField(data["refined"]),
            let cropFlags = arrayField(data["cropFlags"], boolField),
            let boxFit = arrayField(data["boxFit"], { caseField($0, of: [BoxFit.box, .slip]) }),
            let sample = boolField(data["sample"]), let claim = nullableField(data["claim"], SlipClaim.init(field:))
        else { return nil }
        self.init(
            ticketId: ticketId, seat: seat, captureId: captureId, capturedAt: capturedAt, capturedBy: capturedBy,
            boxCount: boxCount, refined: refined, cropFlags: cropFlags, boxFit: boxFit, sample: sample, claim: claim,
            attempts: SlipAttempts(field: data["attempts"], captureId: captureId),
            cloudRearm: CloudRearm(field: data["cloudRearm"]))
    }

    public func data() -> [String: Any] {
        var data: [String: Any] = [
            "ticketId": ticketId, "seat": storedInteger(seat), "captureId": captureId,
            "capturedAt": storedNumber(capturedAt), "capturedBy": capturedBy, "boxCount": storedInteger(boxCount),
            "refined": refined, "cropFlags": cropFlags, "boxFit": boxFit.map(\.rawValue), "sample": sample,
            "claim": storedNullable(claim) { $0.data() }, "attempts": attempts.data(),
        ]
        if let cloudRearm { data["cloudRearm"] = cloudRearm.data() }
        return data
    }
}

/// `slipImages/{slipId}`: the JPEGs of a capture.
public struct SlipImagesDoc: FirestoreDocument, Equatable {
    public var ticketId: String
    public var seat: Int
    public var captureId: String
    public var boxesView: Data
    public var boxesViewReversed: Data
    public var boxes: [Data]
    /// Epoch ms from which the images may be deleted.
    public var deleteAfter: Double?

    public init(
        ticketId: String, seat: Int, captureId: String, boxesView: Data, boxesViewReversed: Data, boxes: [Data],
        deleteAfter: Double?
    ) {
        self.ticketId = ticketId
        self.seat = seat
        self.captureId = captureId
        self.boxesView = boxesView
        self.boxesViewReversed = boxesViewReversed
        self.boxes = boxes
        self.deleteAfter = deleteAfter
    }

    public init?(data: [String: Any]) {
        guard let ticketId = stringField(data["ticketId"]), let seat = integerField(data["seat"]),
            let captureId = stringField(data["captureId"]), let boxesView = bytesField(data["boxesView"]),
            let boxesViewReversed = bytesField(data["boxesViewReversed"]),
            let boxes = arrayField(data["boxes"], bytesField),
            let deleteAfter = nullableField(data["deleteAfter"], timeField)
        else { return nil }
        self.init(
            ticketId: ticketId, seat: seat, captureId: captureId, boxesView: boxesView,
            boxesViewReversed: boxesViewReversed, boxes: boxes, deleteAfter: deleteAfter)
    }

    public func data() -> [String: Any] {
        [
            "ticketId": ticketId, "seat": storedInteger(seat), "captureId": captureId, "boxesView": boxesView,
            "boxesViewReversed": boxesViewReversed, "boxes": boxes,
            "deleteAfter": storedNullable(deleteAfter, storedNumber),
        ]
    }
}

// MARK: - Readings

/// A reading of the box `box` (from 1), the web's `Reading & { box: number }`.
public struct BoxReading: Equatable, Sendable {
    public var reading: Reading
    public var box: Int

    public init(reading: Reading, box: Int) {
        self.reading = reading
        self.box = box
    }

    /// The reading's fields and `box`. `mark` goes only as `"illegible"` and `ms` only with a value, as a Double: the
    /// web declares both optional, and parseReading drops a reading whose `mark` or `ms` is null.
    func data() -> [String: Any] {
        var data: [String: Any] = [
            "readerId": reading.readerId.rawValue, "kind": reading.kind.rawValue, "source": reading.source.rawValue,
            "model": reading.model, "raw": reading.raw, "at": storedNumber(reading.at), "box": storedInteger(box),
        ]
        if reading.illegible { data["mark"] = "illegible" }
        if let ms = reading.ms { data["ms"] = ms }
        return data
    }
}

/// `readings/{auto id}`: a batch of readings of one capture. It reads as `parseReadingBatch` does, which drops (and
/// counts) the readings that do not hold up.
public struct ReadingBatchDoc: FirestoreDocument, Equatable {
    public var ticketId: String
    public var seat: Int
    public var captureId: String
    public var deviceId: String
    public var readings: [BoxReading]

    public init(ticketId: String, seat: Int, captureId: String, deviceId: String, readings: [BoxReading]) {
        self.ticketId = ticketId
        self.seat = seat
        self.captureId = captureId
        self.deviceId = deviceId
        self.readings = readings
    }

    public init?(data: [String: Any]) {
        guard let parsed = parseReadingBatch(data) else { return nil }
        self = parsed.batch
    }

    public func data() -> [String: Any] {
        [
            "ticketId": ticketId, "seat": storedInteger(seat), "captureId": captureId, "deviceId": deviceId,
            "readings": readings.map { $0.data() },
        ]
    }
}

// MARK: - Devices and settings

public enum DeviceKind: String, Sendable {
    case webDesktop = "web_desktop", webMobile = "web_mobile", ios
}

/// `devices/{deviceId}`.
public struct DeviceDoc: FirestoreDocument, Equatable {
    public var kind: DeviceKind
    public var canReadLocal: Bool
    public var lastActiveAt: Double

    public init(kind: DeviceKind, canReadLocal: Bool, lastActiveAt: Double) {
        self.kind = kind
        self.canReadLocal = canReadLocal
        self.lastActiveAt = lastActiveAt
    }

    public init?(data: [String: Any]) {
        guard let kind = caseField(data["kind"], of: [DeviceKind.webDesktop, .webMobile, .ios]),
            let canReadLocal = boolField(data["canReadLocal"]), let lastActiveAt = timeField(data["lastActiveAt"])
        else { return nil }
        self.init(kind: kind, canReadLocal: canReadLocal, lastActiveAt: lastActiveAt)
    }

    public func data() -> [String: Any] {
        ["kind": kind.rawValue, "canReadLocal": canReadLocal, "lastActiveAt": storedNumber(lastActiveAt)]
    }
}

/// `meta/settings`. The web saves it with merge, so it may hold only the fields the teacher changed: it reads
/// partially, and a preference that is absent or not one of the three is nil. iOS writes only `imagePreference`,
/// with merge; `uiLanguage` is the web's.
public struct SettingsDoc: Equatable, Sendable {
    public var imagePreference: ImagePreference?

    public init(imagePreference: ImagePreference?) {
        self.imagePreference = imagePreference
    }

    public init(data: [String: Any]) {
        self.init(imagePreference: caseField(data["imagePreference"], of: [ImagePreference.devicesOnly, .auto, .cloud]))
    }

    /// The fields to merge: nothing without a preference.
    public func data() -> [String: Any] {
        imagePreference.map { ["imagePreference": $0.rawValue] } ?? [:]
    }
}

// MARK: - Suggestions, plans and notes

public enum SuggestionStatus: String, Sendable {
    case suggested, confirmed, rejected
}

/// A conceptual error the cloud proposes, without an id yet: the web's `Omit<Misconception, 'id'>`.
public struct NewMisconception: Equatable, Sendable {
    public var name: String
    public var explanation: String
    public var hint: String

    public init(name: String, explanation: String, hint: String) {
        self.name = name
        self.explanation = explanation
        self.hint = hint
    }

    init?(field value: Any?) {
        guard let object = objectField(value), let name = stringField(object["name"]),
            let explanation = stringField(object["explanation"]), let hint = stringField(object["hint"])
        else { return nil }
        self.init(name: name, explanation: explanation, hint: hint)
    }

    func data() -> [String: Any] {
        ["name": name, "explanation": explanation, "hint": hint]
    }
}

/// `suggestions/{auto id}`: an unforeseen answer the cloud assigned to an error of the ticket (`misconceptionId`) or
/// to a new one. Its source is always `IN_CLOUD`.
public struct SuggestionDoc: FirestoreDocument, Equatable {
    public var ticketId: String
    public var question: Int
    public var answer: String
    public var misconceptionId: String?
    public var newMisconception: NewMisconception?
    public var status: SuggestionStatus
    public var source: InferenceSource
    public var model: String

    public init(
        ticketId: String, question: Int, answer: String, misconceptionId: String?, newMisconception: NewMisconception?,
        status: SuggestionStatus, source: InferenceSource, model: String
    ) {
        self.ticketId = ticketId
        self.question = question
        self.answer = answer
        self.misconceptionId = misconceptionId
        self.newMisconception = newMisconception
        self.status = status
        self.source = source
        self.model = model
    }

    public init?(data: [String: Any]) {
        guard let ticketId = stringField(data["ticketId"]), let question = integerField(data["question"]),
            let answer = stringField(data["answer"]),
            let misconceptionId = nullableField(data["misconceptionId"], stringField),
            let newMisconception = nullableField(data["newMisconception"], NewMisconception.init(field:)),
            let status = caseField(data["status"], of: [SuggestionStatus.suggested, .confirmed, .rejected]),
            let source = caseField(data["source"], of: [InferenceSource.inCloud]), let model = stringField(data["model"])
        else { return nil }
        self.init(
            ticketId: ticketId, question: question, answer: answer, misconceptionId: misconceptionId,
            newMisconception: newMisconception, status: status, source: source, model: model)
    }

    public func data() -> [String: Any] {
        [
            "ticketId": ticketId, "question": storedInteger(question), "answer": answer,
            "misconceptionId": storedNullable(misconceptionId) { $0 },
            "newMisconception": storedNullable(newMisconception) { $0.data() }, "status": status.rawValue,
            "source": source.rawValue, "model": model,
        ]
    }
}

/// `plans/{ticketId}`: the output of plan_reteach, which its reader passes through its parser. Its source is always
/// `IN_CLOUD`.
public struct PlanDoc: FirestoreDocument, Equatable {
    public var ticketId: String
    public var plan: [String: JSONValue]
    public var source: InferenceSource
    public var model: String
    public var createdAt: Double

    public init(ticketId: String, plan: [String: JSONValue], source: InferenceSource, model: String, createdAt: Double) {
        self.ticketId = ticketId
        self.plan = plan
        self.source = source
        self.model = model
        self.createdAt = createdAt
    }

    public init?(data: [String: Any]) {
        guard let ticketId = stringField(data["ticketId"]), let object = objectField(data["plan"]),
            case .object(let plan)? = JSONValue(foundation: object),
            let source = caseField(data["source"], of: [InferenceSource.inCloud]), let model = stringField(data["model"]),
            let createdAt = timeField(data["createdAt"])
        else { return nil }
        self.init(ticketId: ticketId, plan: plan, source: source, model: model, createdAt: createdAt)
    }

    public func data() -> [String: Any] {
        [
            "ticketId": ticketId, "plan": plan.mapValues(storedJSON), "source": source.rawValue, "model": model,
            "createdAt": storedNumber(createdAt),
        ]
    }
}

public enum NoteKind: String, Sendable {
    case personal, template
}

/// `notes/{ticketId}-{seat}`: a student's note, sealed with the class key. Its source is `ON_DEVICE` or `IN_CLOUD`.
public struct NoteDoc: FirestoreDocument, Equatable {
    public var ticketId: String
    public var classId: String
    public var seat: Int
    public var sealed: Data
    public var kind: NoteKind
    public var source: InferenceSource
    public var createdAt: Double

    public init(
        ticketId: String, classId: String, seat: Int, sealed: Data, kind: NoteKind, source: InferenceSource,
        createdAt: Double
    ) {
        self.ticketId = ticketId
        self.classId = classId
        self.seat = seat
        self.sealed = sealed
        self.kind = kind
        self.source = source
        self.createdAt = createdAt
    }

    public init?(data: [String: Any]) {
        guard let ticketId = stringField(data["ticketId"]), let classId = stringField(data["classId"]),
            let seat = integerField(data["seat"]), let sealed = bytesField(data["sealed"]),
            let kind = caseField(data["kind"], of: [NoteKind.personal, .template]),
            let source = caseField(data["source"], of: [InferenceSource.onDevice, .inCloud]),
            let createdAt = timeField(data["createdAt"])
        else { return nil }
        self.init(
            ticketId: ticketId, classId: classId, seat: seat, sealed: sealed, kind: kind, source: source,
            createdAt: createdAt)
    }

    public func data() -> [String: Any] {
        [
            "ticketId": ticketId, "classId": classId, "seat": storedInteger(seat), "sealed": sealed,
            "kind": kind.rawValue, "source": source.rawValue, "createdAt": storedNumber(createdAt),
        ]
    }
}
