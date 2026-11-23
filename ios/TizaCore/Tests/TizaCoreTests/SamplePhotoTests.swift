import CoreGraphics
import Foundation
import Testing
import TizaCore

// The 12 sample photos of the sample class (web/public/demo/photos/, bundled by the app), taken the way the app's
// "Use sample photos" takes them: pixelBuffer(fromImageData:), cgImage(), detectQrCodes and captureFromPixels with the
// real JPEG encoder. Unlike QrParityTests these are not gated by TIZA_PARITY, so they run wherever the suite runs:
// macOS with `swift test`, and the iOS simulator with `xcodebuild test`, which has no Neural Engine for Vision.

private let samplePhotos = [
    "iphone16-1.jpg", "iphone16-2.jpg", "iphone16-3.jpg", "motog32-4.jpg", "iphone16-5.jpg", "iphone16-6.jpg",
    "motog32-7.jpg", "iphone16-8.jpg", "iphone16-9.jpg", "iphone16-10.jpg", "iphone16-11.jpg", "iphone16-12.jpg",
]

/// The seat in a sample photo's name: `iphone16-10.jpg` is seat 10.
private func seat(of name: String) throws -> Int {
    try #require(Int(name.split(separator: "-").last?.split(separator: ".").first ?? ""))
}

private func load(_ name: String) throws -> (PixelBuffer, CGImage) {
    let url = try repoRoot().appendingPathComponent("web/public/demo/photos/\(name)")
    let photo = try pixelBuffer(fromImageData: Data(contentsOf: url))
    return (photo, try #require(photo.cgImage()))
}

@Suite struct SamplePhotoTests {
    @Test("the 12 sample photos are the bundled ones") func listMatchesTheFolder() throws {
        let dir = try repoRoot().appendingPathComponent("web/public/demo/photos")
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".jpg") }
        #expect(files.sorted() == samplePhotos.sorted())
    }

    @Test("Vision finds the two QR codes of each sample photo", arguments: samplePhotos)
    func findsBothQrCodes(_ name: String) throws {
        let seat = try seat(of: name)
        let (_, image) = try load(name)
        let detections = try detectQrCodes(in: image)
        #expect(detections.map(\.text).sorted() == ["T1:DEM00001:\(seat):A", "T1:DEM00001:\(seat):B"])
        #expect(detections.allSatisfy { $0.corners.count == 4 })
    }

    @Test("each sample photo is captured with its seat, as Use sample photos does", arguments: samplePhotos)
    func isCaptured(_ name: String) throws {
        let (photo, image) = try load(name)
        let ctx = CaptureContext(
            ticketId: "DEM00001", boxCount: 5, seatCount: 14, deviceId: "test", now: 0, sample: true,
            newId: { "capture" })
        let result = try captureFromPixels(
            photo, image: image, ctx: ctx, detect: detectQrCodes(in:),
            encode: { try encodeJpeg($0, quality: $1) })
        guard case .success(let captured) = result else {
            Issue.record("\(name) was not captured: \(result)")
            return
        }
        #expect(captured.slip.seat == (try seat(of: name)))
        #expect(captured.slip.sample)
    }
}
