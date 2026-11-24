import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import TizaCore

// One test per `it` of web/test/captureSlip.test.ts, with the same name and the same assertions: the captureFromPixels
// ones with a fake detector and a fake encoder, and the captureSlip (browser) ones on pixelBuffer(fromImageData:), the
// Swift decoding step. Also the `it`s of web/test/detectQr.test.ts on dedupeDetections, and the checks with no `it` on
// the web: the quality rounds, an out-of-range box count, errors of `detect` and `encode`, and the JPEG metadata. The
// names of the ported tests are the web's titles, so that each one can be found next to its original.

@Suite struct CaptureTests {}

private let NOW = 1_763_640_000_000.0

/// A `newId` that counts its calls.
private final class NewId: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    var calls: Int { lock.withLock { count } }

    func next() -> String {
        lock.withLock { count += 1 }
        return "capture-1"
    }
}

private func context(
    ticketId: String = "TEST0001", boxCount: Int = 5, seatCount: Int = 14, sample: Bool = false,
    newId: @escaping @Sendable () -> String = { "capture-1" }
) -> CaptureContext {
    CaptureContext(
        ticketId: ticketId, boxCount: boxCount, seatCount: seatCount, deviceId: "device-1", now: NOW, sample: sample,
        newId: newId)
}

/// The exact synthetic slip, with the printed stroke of the boxes: it refines.
private func printedPhoto() -> PixelBuffer {
    var photo = blankPhoto()
    drawBoxes(&photo)
    return photo
}

/// The width and height of the buffer and the quality in hundredths: so one can see which image was encoded and with
/// what quality.
private func mark(_ buf: PixelBuffer, _ quality: Double) -> Data {
    Data([
        UInt8(buf.width >> 8), UInt8(buf.width & 255), UInt8(buf.height >> 8), UInt8(buf.height & 255),
        UInt8(jsRound(quality * 100)),
    ])
}

/// A fake encoder that records each call. By default it returns `mark`. With `size`, it returns that many bytes, with
/// the quality in hundredths in the first one.
private final class FakeEncoder {
    struct Call {
        let width: Int
        let height: Int
        let quality: Double
    }

    private(set) var calls: [Call] = []
    private let size: ((Double) -> Int)?

    init(size: ((Double) -> Int)? = nil) {
        self.size = size
    }

    func encode(_ buf: PixelBuffer, _ quality: Double) -> Data {
        calls.append(Call(width: buf.width, height: buf.height, quality: quality))
        guard let size else { return mark(buf, quality) }
        var out = Data(count: size(quality))
        out[0] = UInt8(jsRound(quality * 100))
        return out
    }

    /// The qualities each buffer of `buf`'s size was encoded with, in order.
    func qualities(of buf: PixelBuffer) -> [Double] {
        calls.filter { $0.width == buf.width && $0.height == buf.height }.map(\.quality)
    }
}

private func capture(
    _ photo: PixelBuffer, _ ctx: CaptureContext, _ detections: [QrDetection], _ encoder: FakeEncoder = FakeEncoder()
) throws -> Result<CapturedSlip, CaptureRejection> {
    try captureFromPixels(
        photo, image: #require(photo.cgImage()), ctx: ctx, detect: { _ in detections }, encode: encoder.encode)
}

private func rejectionOf(_ r: Result<CapturedSlip, CaptureRejection>) -> CaptureRejection? {
    if case .failure(let reason) = r { return reason }
    return nil
}

/// What rectifyFromDetections gives on its own with the same photo: the buffers the capture has to encode.
private func rectified(_ photo: PixelBuffer, _ detections: [QrDetection], boxCount: Int = 5) throws -> RectifiedSlip {
    try rectifyFromDetections(photo, detections: detections, boxCount: boxCount).get()
}

private func uniqued(_ values: [Double]) -> [Double] {
    values.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
}

private struct Boom: Error, Equatable {}

// MARK: - captureSlip.test.ts: captureFromPixels

extension CaptureTests {
    @Suite("captureFromPixels") struct CaptureFromPixelsTests {
        @Test("happy path: the slip with the capture fields and the images as JPEG, without the original photo")
        func happyPath() throws {
            let photo = printedPhoto()
            let detections = tiltedDetections(H, 0, seat: 3)
            let ids = NewId()
            let encoder = FakeEncoder()
            let captured = try capture(photo, context(newId: { ids.next() }), detections, encoder).get()
            let (slip, images) = (captured.slip, captured.images)

            #expect(ids.calls == 1)
            #expect(slip == SlipDoc(
                ticketId: "TEST0001", seat: 3, captureId: "capture-1", capturedAt: NOW, capturedBy: "device-1",
                boxCount: 5, refined: true, cropFlags: [false, false, false, false, false],
                boxFit: [.box, .box, .box, .box, .box], sample: false, claim: nil,
                attempts: SlipAttempts(captureId: "capture-1", log: [:], exhaustedBoxes: [])))
            // The time is written as an integer, as the web's Date.now() gives it.
            #expect(slip.data()["capturedAt"] as? Int64 == 1_763_640_000_000)

            #expect(images.data().keys.sorted()
                == ["boxes", "boxesView", "boxesViewReversed", "captureId", "deleteAfter", "seat", "ticketId"])
            #expect(images.ticketId == "TEST0001")
            #expect(images.seat == 3)
            #expect(images.captureId == "capture-1")
            #expect(images.deleteAfter == nil)
            // The view with 0.85, each crop with 0.9 and the reversed view with 0.85.
            let expected = try rectified(photo, detections)
            #expect(captured.rectified == expected)
            #expect(images.boxesView == mark(expected.boxesView, 0.85))
            #expect(images.boxes == expected.boxes.map { mark($0, 0.9) })
            #expect(images.boxesViewReversed == mark(expected.boxesViewReversed, 0.85))

            // A single JPEG round (view, 5 crops, reversed view) and never the whole photo.
            #expect(encoder.calls.count == 7)
            #expect(!encoder.calls.contains { $0.width == photo.width && $0.height == photo.height })
        }

        @Test("sample comes from the context") func sampleFromContext() throws {
            let captured = try capture(printedPhoto(), context(sample: true), tiltedDetections(H, 0, seat: 3)).get()
            #expect(captured.slip.sample == true)
        }

        @Test("with boxCount 4: 4 crops and boxCount 4 in the slip") func boxCountFour() throws {
            let captured = try capture(printedPhoto(), context(boxCount: 4), tiltedDetections(H, 0, seat: 3)).get()
            #expect(captured.slip.boxCount == 4)
            #expect(captured.images.boxes.count == 4)
            #expect(captured.slip.cropFlags.count == 4)
            #expect(captured.slip.boxFit.count == 4)
        }

        @Test("a slip from another ticket → other_ticket with its id, before straightening") func otherTicket() throws {
            let photo = printedPhoto()
            let encoder = FakeEncoder()
            let ids = NewId()
            let both = tiltedDetections(H, 0, seat: 3)
            #expect(try rejectionOf(capture(photo, context(ticketId: "K7M2Q9XA", newId: { ids.next() }), both, encoder))
                == .otherTicket("TEST0001"))
            // With a single QR, rectifying would give one_qr: the check comes first.
            #expect(try rejectionOf(capture(photo, context(ticketId: "K7M2Q9XA"), [both[1]], encoder))
                == .otherTicket("TEST0001"))
            // A slip of this ticket with one of another ticket in the same photo: also.
            let other = both.map {
                QrDetection(text: $0.text.replacingOccurrences(of: "TEST0001", with: "R2X5K7QA"), corners: $0.corners)
            }
            #expect(try rejectionOf(capture(photo, context(), both + [other[0]], encoder)) == .otherTicket("R2X5K7QA"))
            #expect(encoder.calls.isEmpty)
            #expect(ids.calls == 0)
        }

        @Test("seat 15 with seatCount 14 → seat_out_of_range with the number, before straightening") func seatOutOfRange() throws {
            let photo = printedPhoto()
            let encoder = FakeEncoder()
            let both = tiltedDetections(H, 0, seat: 15)
            #expect(try rejectionOf(capture(photo, context(seatCount: 14), both, encoder)) == .seatOutOfRange(15))
            #expect(try rejectionOf(capture(photo, context(seatCount: 14), [both[0]], encoder)) == .seatOutOfRange(15))
            #expect(encoder.calls.isEmpty)
            // 14 is in.
            #expect(try capture(photo, context(seatCount: 14), tiltedDetections(H, 0, seat: 14), encoder).get().slip.seat == 14)
        }

        @Test("a QR that is not Tiza does not count as another ticket") func foreignQrIsNotOtherTicket() throws {
            let square = [CGPoint(x: 0, y: 0), CGPoint(x: 9, y: 0), CGPoint(x: 9, y: 9), CGPoint(x: 0, y: 9)]
            let detections = tiltedDetections(H, 0, seat: 3) + [QrDetection(text: "https://example.com", corners: square)]
            #expect(try capture(printedPhoto(), context(), detections).get().slip.seat == 3)
        }

        @Test("straightening failures pass through as they are, without encoding anything") func rectifyFailuresPassThrough() throws {
            let photo = printedPhoto()
            let encoder = FakeEncoder()
            let both = tiltedDetections(H, 0, seat: 3)
            #expect(try rejectionOf(capture(photo, context(), [], encoder)) == .rectify(.noQr))
            #expect(try rejectionOf(capture(photo, context(), [both[0]], encoder)) == .rectify(.oneQr))
            #expect(try rejectionOf(capture(photo, context(), [QrDetection(text: "hola", corners: both[0].corners)], encoder))
                == .rectify(.badPayload))
            #expect(encoder.calls.isEmpty)
        }

        @Test("a photo without printed boxes → refined: false, all cropFlags true and boxFit in slip, and it is saved anyway")
        func blankPhotoIsSavedUnrefined() throws {
            let captured = try capture(blankPhoto(), context(), tiltedDetections(H, 0, seat: 3)).get()
            #expect(captured.slip.refined == false)
            #expect(captured.slip.cropFlags == [true, true, true, true, true])
            #expect(captured.slip.boxFit == [.slip, .slip, .slip, .slip, .slip])
            #expect(captured.images.boxes.count == 5)
        }

        @Test("if the total exceeds MAX_IMAGES_BYTES, it re-encodes everything with 0.15 less quality, never below 0.5")
        func reencodesWithLowerQuality() throws {
            #expect(maxImagesBytes == 900_000)
            // 7 images of 150 000 bytes (1 050 000) while the quality is above 0.6; at 0.6 or below, of 100 000 (700 000).
            let encoder = FakeEncoder { $0 > 0.6 ? 150_000 : 100_000 }
            let photo = printedPhoto()
            let detections = tiltedDetections(H, 0, seat: 3)
            let images = try capture(photo, context(), detections, encoder).get().images
            let expected = try rectified(photo, detections)
            #expect(encoder.qualities(of: expected.boxesView) == [0.85, 0.7, 0.55])
            #expect(encoder.qualities(of: expected.boxesViewReversed) == [0.85, 0.7, 0.55])
            // The 5 crops have the same size: 5 calls per round.
            #expect(encoder.qualities(of: expected.boxes[0]) == [0.9, 0.75, 0.6].flatMap { Array(repeating: $0, count: 5) })
            // What is kept is the third round.
            #expect(images.boxesView[0] == 55)
            #expect(images.boxesViewReversed[0] == 55)
            #expect(images.boxes.map { [$0.count, Int($0[0])] } == Array(repeating: [100_000, 60], count: 5))
        }

        @Test("an encode that returns 1 MB per image → images_too_large, after lowering the quality down to 0.5")
        func imagesTooLarge() throws {
            let encoder = FakeEncoder { _ in 1_000_000 }
            let photo = printedPhoto()
            let detections = tiltedDetections(H, 0, seat: 3)
            let ids = NewId()
            let r = try capture(photo, context(newId: { ids.next() }), detections, encoder)
            #expect(rejectionOf(r) == .imagesTooLarge(7_000_000))
            let expected = try rectified(photo, detections)
            #expect(uniqued(encoder.qualities(of: expected.boxesView)) == [0.85, 0.7, 0.55, 0.5])
            #expect(uniqued(encoder.qualities(of: expected.boxesViewReversed)) == [0.85, 0.7, 0.55, 0.5])
            #expect(uniqued(encoder.qualities(of: expected.boxes[0])) == [0.9, 0.75, 0.6, 0.5])
            // Four rounds of 7 images, none below 0.5.
            #expect(encoder.calls.count == 28)
            #expect(encoder.calls.map(\.quality).min() == 0.5)
            #expect(ids.calls == 0)
        }

        /// The web's rectifyFromDetections throws a RangeError, so its captureFromPixels rejects; the Swift one traps,
        /// so the capture throws before rectifying, at the same step.
        @Test func boxCountOutOfRangeThrowsBeforeRectifying() throws {
            let photo = printedPhoto()
            let both = tiltedDetections(H, 0, seat: 3)
            for boxCount in [0, 6] {
                let encoder = FakeEncoder()
                #expect(throws: LayoutError.boxCountOutOfRange(boxCount)) {
                    try capture(photo, context(boxCount: boxCount), both, encoder)
                }
                #expect(encoder.calls.isEmpty)
            }
            // The QR checks still come first, as on the web.
            #expect(try rejectionOf(capture(photo, context(ticketId: "K7M2Q9XA", boxCount: 0), both)) == .otherTicket("TEST0001"))
        }

        @Test func detectAndEncodeErrorsAreThrown() throws {
            let photo = printedPhoto()
            let image = try #require(photo.cgImage())
            #expect(throws: Boom()) {
                try captureFromPixels(photo, image: image, ctx: context(), detect: { _ in throw Boom() }, encode: FakeEncoder().encode)
            }
            let detections = tiltedDetections(H, 0, seat: 3)
            #expect(throws: Boom()) {
                try captureFromPixels(photo, image: image, ctx: context(), detect: { _ in detections }, encode: { _, _ in throw Boom() })
            }
        }
    }
}

// MARK: - captureSlip.test.ts: captureSlip (browser), on pixelBuffer(fromImageData:)

/// A small JPEG written by ImageIO, of an opaque grey 40 x 30 image, with EXIF orientation `orientation` if given.
private func smallJpeg(orientation: Int? = nil) throws -> Data {
    let image = try #require(solid(40, 30, [128, 128, 128]).cgImage())
    let data = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil))
    var properties: [CFString: Any] = [:]
    if let orientation { properties[kCGImagePropertyOrientation] = orientation }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    try #require(CGImageDestinationFinalize(destination))
    return data as Data
}

/// `jpeg` with the width and height of its SOF segment replaced: the header says `width` x `height`, the scan stays.
private func withFrameSize(_ jpeg: Data, width: Int, height: Int) throws -> Data {
    var bytes = [UInt8](jpeg)
    var i = 2
    while i + 9 <= bytes.count, bytes[i] == 0xFF {
        let marker = bytes[i + 1]
        if (0xC0...0xC2).contains(marker) {
            bytes[i + 5] = UInt8(height >> 8)
            bytes[i + 6] = UInt8(height & 255)
            bytes[i + 7] = UInt8(width >> 8)
            bytes[i + 8] = UInt8(width & 255)
            return Data(bytes)
        }
        i += 2 + (Int(bytes[i + 2]) << 8 | Int(bytes[i + 3]))
    }
    Issue.record("no SOF in the JPEG")
    throw CocoaError(.fileReadCorruptFile)
}

/// A 1-bit grey image: `width` x `height` pixels in `width * height / 8` bytes.
private func oneBitImage(width: Int, height: Int) -> CGImage? {
    let bytesPerRow = (width + 7) / 8
    guard let provider = CGDataProvider(data: Data(count: bytesPerRow * height) as CFData) else { return nil }
    return CGImage(
        width: width, height: height, bitsPerComponent: 1, bitsPerPixel: 1, bytesPerRow: bytesPerRow,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: [], provider: provider, decode: nil, shouldInterpolate: false,
        intent: .defaultIntent)
}

/// How decoding failed, or nil if it did not.
private func decodeRejection(_ decode: () throws -> PixelBuffer) -> CaptureRejection? {
    do {
        _ = try decode()
        return nil
    } catch {
        return error as? CaptureRejection
    }
}

extension CaptureTests {
    @Suite("captureSlip (browser)") struct DecodingTests {
        @Test("a 50 MP JPEG is rejected with photo_too_large by its header, without decoding it")
        func photoTooLargeBeforeDecoding() throws {
            let jpeg = try withFrameSize(smallJpeg(), width: 8160, height: 6120)
            var created = 0
            let rejection = decodeRejection {
                try pixelBuffer(fromImageData: jpeg) { _ in
                    created += 1
                    return nil
                }
            }
            #expect(rejection == .photoTooLarge)
            #expect(created == 0)
            #expect(decodeRejection { try pixelBuffer(fromImageData: jpeg) } == .photoTooLarge)
        }

        @Test("a 12 MP JPEG passes the header check and is decoded; if it cannot be → decode_failed")
        func twelveMegapixelsIsDecoded() throws {
            let jpeg = try withFrameSize(smallJpeg(), width: 4000, height: 3000)
            var created = 0
            let rejection = decodeRejection {
                try pixelBuffer(fromImageData: jpeg) { _ in
                    created += 1
                    return nil
                }
            }
            #expect(rejection == .decodeFailed)
            #expect(created == 1)
            // What ImageIO cannot open at all is decodeFailed too.
            #expect(decodeRejection { try pixelBuffer(fromImageData: Data([1, 2, 3, 4, 5])) } == .decodeFailed)
            // A photo within the cap decodes, in its stored pixels: the EXIF orientation is not applied.
            for orientation in [nil, 6] {
                let photo = try pixelBuffer(fromImageData: smallJpeg(orientation: orientation))
                #expect([photo.width, photo.height] == [40, 30] as [Int])
            }
        }

        @Test("with no size in the header (another format), the cap is set by fileToPixelBuffer: PhotoTooLargeError → photo_too_large")
        func capOnTheImageWithoutHeaderSize() throws {
            let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
            let huge = try #require(oneBitImage(width: 9000, height: 6000))
            var created = 0
            let rejection = decodeRejection {
                try pixelBuffer(fromImageData: png) { _ in
                    created += 1
                    return huge
                }
            }
            #expect(rejection == .photoTooLarge)
            #expect(created == 1)
        }
    }
}

// MARK: - detectQr.test.ts

/// A square detection of side `side` with its top-left corner at (x, y).
private func square(_ text: String, _ x: Double, _ y: Double, side: Double = 100) -> QrDetection {
    QrDetection(text: text, corners: [
        CGPoint(x: x, y: y), CGPoint(x: x + side, y: y), CGPoint(x: x + side, y: y + side), CGPoint(x: x, y: y + side),
    ])
}

private func described(_ detections: [QrDetection]) -> [String] {
    detections.map { "\($0.text) \($0.corners)" }
}

extension CaptureTests {
    @Suite("dedupeDetections") struct DedupeTests {
        @Test("keeps one of two equal detections") func keepsOneOfTwoEqual() {
            let first = square("T1:TEST0001:17:A", 100, 100)
            #expect(described(dedupeDetections([first, square("T1:TEST0001:17:A", 103, 98)])) == described([first]))
        }

        @Test("keeps two detections of the same text with distant centers") func keepsSameTextFarApart() {
            let detections = [square("T1:TEST0001:17:A", 100, 100), square("T1:TEST0001:17:A", 600, 100)]
            #expect(described(dedupeDetections(detections)) == described(detections))
        }

        @Test("keeps two detections of different text in the same place") func keepsOtherTextSamePlace() {
            let detections = [square("T1:TEST0001:17:A", 100, 100), square("T1:TEST0001:17:B", 100, 100)]
            #expect(described(dedupeDetections(detections)) == described(detections))
        }
    }
}

// MARK: - No `it` on the web

/// The markers of the segments before the scan, from the one after SOI to SOS; nil if they do not hold up.
private func segmentMarkers(_ jpeg: Data) -> [UInt8]? {
    let bytes = [UInt8](jpeg)
    guard bytes.count >= 4, bytes[0] == 0xFF, bytes[1] == 0xD8 else { return nil }
    var markers: [UInt8] = []
    var i = 2
    while i + 4 <= bytes.count, bytes[i] == 0xFF {
        let marker = bytes[i + 1]
        markers.append(marker)
        if marker == 0xDA { return markers }
        i += 2 + (Int(bytes[i + 2]) << 8 | Int(bytes[i + 3]))
    }
    return nil
}

/// A buffer of pseudo-random colours, which JPEG cannot squeeze much: its size follows the quality.
private func noise(_ width: Int, _ height: Int) -> PixelBuffer {
    var state: UInt32 = 12345
    var data = [UInt8](repeating: 255, count: width * height * 4)
    for o in stride(from: 0, to: data.count, by: 4) {
        for c in 0..<3 {
            state = state &* 1_103_515_245 &+ 12345
            data[o + c] = UInt8(truncatingIfNeeded: state >> 16)
        }
    }
    return PixelBuffer(width: width, height: height, data: data)
}

extension CaptureTests {
    @Test func qualityRoundsMatchWeb() {
        #expect(qualityRounds.map { [$0.view, $0.boxes, $0.reversed] }
            == [[0.85, 0.9, 0.85], [0.7, 0.75, 0.7], [0.55, 0.6, 0.55], [0.5, 0.5, 0.5]])
    }

    @Test func encodeJpegHasNoMetadata() throws {
        let jpeg = try encodeJpeg(solid(64, 48, [200, 100, 50]), quality: 0.85)
        // Before the scan, JFIF's APP0 and the image's own segments: no APP1 to APP15 (Exif, XMP, ICC, Photoshop) and
        // no comment.
        let markers = try #require(segmentMarkers(jpeg))
        #expect(markers.first == 0xE0)
        #expect(!markers.contains { (0xE1...0xEF).contains($0) || $0 == 0xFE })

        // ImageIO reads it back: no metadata dictionaries, the same size, and the colour as it was (sRGB both ways).
        let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let properties = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        for key in [
            kCGImagePropertyExifDictionary, kCGImagePropertyTIFFDictionary, kCGImagePropertyIPTCDictionary,
            kCGImagePropertyGPSDictionary, kCGImagePropertyMakerAppleDictionary,
        ] {
            #expect(properties[key] == nil, "\(key)")
        }
        let decoded = try pixelBuffer(fromImageData: jpeg)
        #expect([decoded.width, decoded.height] == [64, 48] as [Int])
        #expect(zip(pixelAt(decoded, 32, 24), [200, 100, 50, 255]).allSatisfy { abs($0 - $1) <= 3 })

        // The quality is the one asked for: less quality, fewer bytes.
        let busy = noise(64, 48)
        #expect(try encodeJpeg(busy, quality: 0.5).count < encodeJpeg(busy, quality: 0.9).count)
    }
}
