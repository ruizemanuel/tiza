import CoreGraphics
import Foundation

// Port of captureFromPixels in web/src/capture/captureSlip.ts: from one photo to the two documents of a capture, the
// slip and its images. The original photo does not leave this function: no document carries it, only the boxes view,
// the reversed view and the crops.

/// Why a photo was not saved: the rectification failures as they are, and `decodeFailed` (ImageIO could not open it),
/// `photoTooLarge` (more than 40 000 000 pixels), `otherTicket` (with the other ticket's id), `seatOutOfRange` (with
/// the seat number) and `imagesTooLarge` (with the bytes of the last round).
public enum CaptureRejection: Error, Equatable, Sendable {
    case rectify(RectifyFailure)
    case decodeFailed
    case photoTooLarge
    case otherTicket(String)
    case seatOutOfRange(Int)
    case imagesTooLarge(Int)
}

/// `boxCount`: the ticket's questions. `seatCount`: the class's students. `now`: the capture time, in integer epoch
/// ms, written as it comes. `sample`: captured with "Use sample photos". `newId`: the id of a new capture.
public struct CaptureContext: Sendable {
    public var ticketId: String
    public var boxCount: Int
    public var seatCount: Int
    public var deviceId: String
    public var now: Double
    public var sample: Bool
    public var newId: @Sendable () -> String

    public init(
        ticketId: String, boxCount: Int, seatCount: Int, deviceId: String, now: Double, sample: Bool,
        newId: @escaping @Sendable () -> String
    ) {
        self.ticketId = ticketId
        self.boxCount = boxCount
        self.seatCount = seatCount
        self.deviceId = deviceId
        self.now = now
        self.sample = sample
        self.newId = newId
    }
}

/// The two documents of a capture and the rectified slip they come from, for the screen (the crops and the boxes that
/// go to review).
public struct CapturedSlip: Sendable {
    public var slip: SlipDoc
    public var images: SlipImagesDoc
    public var rectified: RectifiedSlip
}

/// Image bytes per capture, at most: it leaves room under `slipImagesMaxBytes`, the document's cap.
public let maxImagesBytes = 900_000

/// The JPEG quality of the first round, for the view, the crops and the reversed view.
private let firstQualities = (view: 0.85, boxes: 0.9, reversed: 0.85)
/// What the quality goes down each round, and the floor.
private let qualityStep = 0.15
private let minQuality = 0.5

/// The JPEG quality of each round: the first one and then 0.15 less each time without going under 0.5, up to the round
/// where all reach 0.5. Rounded to hundredths: 0.85 − 0.15 is 0.7 and not 0.7000000000000001.
public let qualityRounds: [(view: Double, boxes: Double, reversed: Double)] = {
    func at(_ first: Double, _ round: Int) -> Double {
        max(minQuality, ((first - qualityStep * Double(round)) * 100).rounded() / 100)
    }
    let first = firstQualities
    var rounds: [(view: Double, boxes: Double, reversed: Double)] = []
    var round = 0
    while true {
        let q = (view: at(first.view, round), boxes: at(first.boxes, round), reversed: at(first.reversed, round))
        rounds.append(q)
        if q.view == minQuality && q.boxes == minQuality && q.reversed == minQuality { return rounds }
        round += 1
    }
}()

private struct EncodedImages {
    var boxesView: Data
    var boxes: [Data]
    var boxesViewReversed: Data
}

/// The slip's images in JPEG, in the first quality round whose total is within `maxImagesBytes`; otherwise
/// `imagesTooLarge` with the bytes of the last round. One image at a time: the view, the crops, the reversed view.
private func encodeImages(_ slip: RectifiedSlip, _ encode: (PixelBuffer, Double) throws -> Data) throws
    -> Result<EncodedImages, CaptureRejection>
{
    var bytes = 0
    for q in qualityRounds {
        let boxesView = try encode(slip.boxesView, q.view)
        let boxes = try slip.boxes.map { try encode($0, q.boxes) }
        let boxesViewReversed = try encode(slip.boxesViewReversed, q.reversed)
        bytes = boxesView.count + boxesViewReversed.count + boxes.reduce(0) { $0 + $1.count }
        if bytes <= maxImagesBytes {
            return .success(EncodedImages(boxesView: boxesView, boxes: boxes, boxesViewReversed: boxesViewReversed))
        }
    }
    return .failure(.imagesTooLarge(bytes))
}

/// The capture of a decoded photo. `image` holds the same pixels as `photo` (for example `photo.cgImage()`): `detect`
/// reads it and the rectification works on `photo`. `detect` and `encode` come from outside: `detectQrCodes` and
/// `encodeJpeg` in the app; fakes in the tests. In order:
/// 1. Detects the QR codes. If a valid payload (`decodeQr`) is of another ticket → `otherTicket`; otherwise, if one
///    has a seat outside 1...seatCount → `seatOutOfRange`. Both before rectifying.
/// 2. `rectifyFromDetections(photo, detections, boxCount)`; its failures pass as they are. A `boxCount` outside
///    1...`SlipLayout.t1.maxBoxes` throws `LayoutError.boxCountOutOfRange` here, as the web's RangeError, instead of
///    reaching the rectification, which traps.
/// 3. JPEG: the view with 0.85, the crops with 0.9 and the reversed view with 0.85. If the total is over
///    `maxImagesBytes`, everything is encoded again with 0.15 less, without going under 0.5; if at 0.5 it is still over
///    → `imagesTooLarge`.
/// 4. The slip, with a new `captureId` from `newId`, no claim and an empty attempt log of this capture, and its
///    images, without a deletion date.
/// An error of `detect` or `encode` is thrown: it is not a problem with the photo. Synchronous and heavy: the app runs
/// it on a queue of its own.
public func captureFromPixels(
    _ photo: PixelBuffer, image: CGImage, ctx: CaptureContext,
    detect: (CGImage) throws -> [QrDetection],
    encode: (PixelBuffer, Double) throws -> Data
) throws -> Result<CapturedSlip, CaptureRejection> {
    let detections = try detect(image)
    let payloads = detections.compactMap { decodeQr($0.text) }
    if let foreign = payloads.first(where: { !codeUnitEqual($0.ticketId, ctx.ticketId) }) {
        return .failure(.otherTicket(foreign.ticketId))
    }
    if let outside = payloads.first(where: { $0.seat < 1 || $0.seat > ctx.seatCount }) {
        return .failure(.seatOutOfRange(outside.seat))
    }

    guard (1...SlipLayout.t1.maxBoxes).contains(ctx.boxCount) else {
        throw LayoutError.boxCountOutOfRange(ctx.boxCount)
    }
    let slip: RectifiedSlip
    switch rectifyFromDetections(photo, detections: detections, boxCount: ctx.boxCount) {
    case .failure(let failure): return .failure(.rectify(failure))
    case .success(let rectified): slip = rectified
    }

    let images: EncodedImages
    switch try encodeImages(slip, encode) {
    case .failure(let rejection): return .failure(rejection)
    case .success(let encoded): images = encoded
    }

    let captureId = ctx.newId()
    let refined = if case .refined? = slip.refinement { true } else { false }
    return .success(CapturedSlip(
        slip: SlipDoc(
            ticketId: slip.ticketId, seat: slip.seat, captureId: captureId, capturedAt: ctx.now,
            capturedBy: ctx.deviceId, boxCount: ctx.boxCount, refined: refined, cropFlags: slip.cropFlags,
            boxFit: slip.boxFit, sample: ctx.sample, claim: nil,
            attempts: SlipAttempts(captureId: captureId, log: [:], exhaustedBoxes: [])),
        images: SlipImagesDoc(
            ticketId: slip.ticketId, seat: slip.seat, captureId: captureId, boxesView: images.boxesView,
            boxesViewReversed: images.boxesViewReversed, boxes: images.boxes, deleteAfter: nil),
        rectified: slip
    ))
}
