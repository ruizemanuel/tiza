import Foundation

// Port of the functions on the documents: slipId, parseReadingBatch, currentReadings and claimDecision of
// web/src/data/schema.ts, captureDocs of web/src/data/codec.ts and localReaderActiveWithin24h of web/src/data/device.ts.
// The `schema` cases of shared/vectors/web.json are the contract. Strings compare by UTF-16 code units, as the web's
// `===` does (see CodeUnits.swift).

/// The id of a student's slip (and of its images document) in a ticket.
public func slipId(ticketId: String, seat: Int) -> String {
    "\(ticketId)-\(seat)"
}

/// The web's `isPositiveInteger`: an integer from 1.
private func positiveInteger(_ value: Any?) -> Int? {
    guard let integer = integerField(value), integer >= 1 else { return nil }
    return integer
}

/// A batch of readings as it comes from Firestore (from this device or another one), or nil if it lacks a non-empty
/// `ticketId`, `captureId` or `deviceId`, a `seat` from 1 or the list `readings`. Each reading goes through
/// `parseReading` and needs an integer `box` from 1; the ones that fail are dropped and counted in `dropped`. Only the
/// contract's fields are kept.
public func parseReadingBatch(_ data: [String: Any]) -> (batch: ReadingBatchDoc, dropped: Int)? {
    guard let ticketId = textField(data["ticketId"]), let seat = positiveInteger(data["seat"]),
        let captureId = textField(data["captureId"]), let deviceId = textField(data["deviceId"]),
        let readings = data["readings"] as? [Any]
    else { return nil }
    let kept = readings.compactMap { value -> BoxReading? in
        guard let object = objectField(value), let box = positiveInteger(object["box"]),
            let reading = parseReading(object)
        else { return nil }
        return BoxReading(reading: reading, box: box)
    }
    let batch = ReadingBatchDoc(ticketId: ticketId, seat: seat, captureId: captureId, deviceId: deviceId, readings: kept)
    return (batch, readings.count - kept.count)
}

/// The readings of the slip's current capture, by box in ascending order. Readings of other captures, other students
/// or other tickets are dropped. Within a box they keep the order of the batches; `resolveBox` sorts them itself.
public func currentReadings(_ slip: SlipDoc, _ batches: [ReadingBatchDoc]) -> [(box: Int, readings: [Reading])] {
    var byBox: [Int: [Reading]] = [:]
    for batch in batches
    where codeUnitEqual(batch.ticketId, slip.ticketId) && batch.seat == slip.seat
        && codeUnitEqual(batch.captureId, slip.captureId)
    {
        for r in batch.readings { byBox[r.box, default: []].append(r.reading) }
    }
    return byBox.sorted { $0.key < $1.key }.map { (box: $0.key, readings: $0.value) }
}

public enum ClaimDecision: String, Sendable {
    case claim, taken, stale
}

/// Whether this device may claim the slip to read it: `stale` if `captureId` is no longer the current capture; `taken`
/// if another device holds it until after `now`; otherwise `claim` (no claim, this device's own, or an expired one).
public func claimDecision(_ slip: SlipDoc, captureId: String, deviceId: String, now: Double) -> ClaimDecision {
    if !codeUnitEqual(slip.captureId, captureId) { return .stale }
    if let claim = slip.claim, !codeUnitEqual(claim.deviceId, deviceId), claim.until > now { return .taken }
    return .claim
}

/// 24 hours, in ms: the window of `localReaderActiveWithin24h` (and of `computerWindowEnd`).
let dayMs = 86_400_000.0

/// Whether a device that reads locally was active in the last 24 hours, the edge included (spec §6.4, "Automatic").
public func localReaderActiveWithin24h(_ devices: [DeviceDoc], now: Double) -> Bool {
    devices.contains { $0.canReadLocal && $0.lastActiveAt >= now - dayMs }
}

/// Image bytes per `slipImages` document, at most. Firestore takes documents of up to 1 MiB; the rest is left for the
/// field names and the metadata.
public let slipImagesMaxBytes = 1_000_000

public enum CaptureDocsError: Error, Equatable, Sendable {
    /// The capture brings `images` box images for a slip of `boxes` boxes.
    case boxImageCount(images: Int, boxes: Int)
    /// The images weigh `bytes`, more than `slipImagesMaxBytes`.
    case imagesTooLarge(bytes: Int)
}

/// The two documents of a capture, under `slipId(ticketId, seat)`: the slip without a claim and with an empty attempt
/// log of its capture, and its images without a deletion date. The images' ticket, student and capture come from the
/// slip. Throws if there is not one image per box or if the images do not fit in a document.
public func captureDocs(slip: SlipDoc, images: SlipImagesDoc) throws
    -> (id: String, slip: SlipDoc, images: SlipImagesDoc)
{
    guard images.boxes.count == slip.boxCount else {
        throw CaptureDocsError.boxImageCount(images: images.boxes.count, boxes: slip.boxCount)
    }
    let size = images.boxesView.count + images.boxesViewReversed.count + images.boxes.reduce(0) { $0 + $1.count }
    guard size <= slipImagesMaxBytes else { throw CaptureDocsError.imagesTooLarge(bytes: size) }

    var captured = slip
    captured.claim = nil
    captured.attempts = SlipAttempts(captureId: slip.captureId, log: [:], exhaustedBoxes: [])
    let stored = SlipImagesDoc(
        ticketId: slip.ticketId, seat: slip.seat, captureId: slip.captureId, boxesView: images.boxesView,
        boxesViewReversed: images.boxesViewReversed, boxes: images.boxes, deleteAfter: nil)
    return (slipId(ticketId: slip.ticketId, seat: slip.seat), captured, stored)
}
