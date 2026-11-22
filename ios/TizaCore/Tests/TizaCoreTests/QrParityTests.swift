import CoreGraphics
import Foundation
import Testing
import TizaCore
import Vision

// Parity of detectQrCodes (Vision) with the web's detector (zxing) on the 184 photos of sets D and B: the batch mode of
// /lab/slip wrote eval/results/DB-crops-web-lote-2026-11-21.json with the QR codes it found in each photo. Each photo
// goes the app's way, pixelBuffer(fromImageData:) and then its cgImage() (no EXIF orientation), and Vision has to find
// the same two QR codes with the same texts. The result is the `qr` section of the newest
// eval/results/DB-crops-ios-parity-*.json, the file of ImagingParityTests; the rest of the file is left as it is. Only
// with TIZA_PARITY=1, in release: `TIZA_PARITY=1 swift test -c release --filter QrParityTests`.

private let webBatchName = "DB-crops-web-lote-2026-11-21.json"
private let photoDirs = ["eval/sets/D/photos", "eval/sets/B/photos"]
private let parityPrefix = "DB-crops-ios-parity-"

private struct WebBatch: Decodable {
    struct Point: Decodable { let x: Double; let y: Double }
    struct Qr: Decodable { let text: String; let corners: [Point] }
    struct Photo: Decodable {
        let photo: String
        /// The seat in the photo's name.
        let nameSeat: Int?
        let qr: [Qr]
    }
    let photos: [Photo]
}

private struct QrParity: Encodable {
    struct Summary: Encodable {
        var photos = 0
        /// Photos where Vision found the two QR codes with the web's texts, and nothing else.
        var bothQr = 0
        /// Photos where Vision read at least one Tiza payload and all carry the seat in the photo's name.
        var rightSeat = 0
        /// Corners compared: the 4 of each QR code found by both, paired by text.
        var corners = 0
        /// Distance between a corner of Vision and the same corner of the web, in photo pixels: mean and largest.
        var meanCornerPx = 0.0
        var maxCornerPx = 0.0
        var maxCornerPhoto = ""
        /// Time of detectQrCodes, without decoding: mean and largest.
        var detectMsPerPhoto = 0.0
        var maxDetectMsPerPhoto = 0.0
    }
    /// A photo where Vision's texts are not the web's. It stays in the file: a photo Vision cannot read is not hidden.
    struct Difference: Encodable {
        let photo: String
        let web: [String]
        let ios: [String]
    }
    let createdAt: String
    let webBatch: String
    let detector: String
    let os: String
    var summary = Summary()
    var differences: [Difference] = []
}

/// The repository root: the first ancestor of this file with the web batch in `eval/results`.
private func repoRoot() throws -> URL {
    var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    while dir.path != "/" {
        if FileManager.default.fileExists(atPath: dir.appendingPathComponent("eval/results/\(webBatchName)").path) { return dir }
        dir.deleteLastPathComponent()
    }
    throw CocoaError(.fileNoSuchFile)
}

private func ms(_ d: Duration) -> Double {
    Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
}

private func line(_ v: some Encodable) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(v)).flatMap { String(data: $0, encoding: .utf8) } ?? "?"
}

@Suite struct QrParityTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["TIZA_PARITY"] == "1"))
    func visionFindsTheWebBatchQrCodes() throws {
        let root = try repoRoot()
        let results = root.appendingPathComponent("eval/results")
        let batch = try JSONDecoder().decode(WebBatch.self, from: Data(contentsOf: results.appendingPathComponent(webBatchName)))
        var report = QrParity(
            createdAt: Date.now.ISO8601Format(), webBatch: webBatchName,
            detector: "VNDetectBarcodesRequest revision \(VNDetectBarcodesRequest().revision), symbologies [.qr]",
            os: ProcessInfo.processInfo.operatingSystemVersionString
        )
        var detectMs: [Double] = []
        var cornerSum = 0.0

        for p in batch.photos {
            report.summary.photos += 1
            let url = try #require(
                photoDirs.map { root.appendingPathComponent("\($0)/\(p.photo)") }.first { FileManager.default.fileExists(atPath: $0.path) },
                "no file for \(p.photo)"
            )
            var found: [QrDetection] = []
            try autoreleasepool {
                let photo = try pixelBuffer(fromImageData: Data(contentsOf: url))
                let image = try #require(photo.cgImage())
                var detections: [QrDetection] = []
                detectMs.append(ms(try ContinuousClock().measure { detections = try detectQrCodes(in: image) }))
                found = detections
            }

            let web = p.qr.map(\.text).sorted()
            let ios = found.map(\.text).sorted()
            if ios == web { report.summary.bothQr += 1 } else {
                report.differences.append(.init(photo: p.photo, web: web, ios: ios))
            }
            let payloads = found.compactMap { decodeQr($0.text) }
            if !payloads.isEmpty, payloads.allSatisfy({ $0.seat == p.nameSeat }) { report.summary.rightSeat += 1 }

            for q in p.qr {
                guard let d = found.first(where: { $0.text == q.text }), d.corners.count == q.corners.count else { continue }
                for (a, b) in zip(d.corners, q.corners) {
                    let distance = hypot(Double(a.x) - b.x, Double(a.y) - b.y)
                    report.summary.corners += 1
                    cornerSum += distance
                    if distance > report.summary.maxCornerPx { (report.summary.maxCornerPx, report.summary.maxCornerPhoto) = (distance, p.photo) }
                }
            }
        }
        report.summary.meanCornerPx = cornerSum / Double(max(1, report.summary.corners))
        report.summary.detectMsPerPhoto = detectMs.reduce(0, +) / Double(max(1, detectMs.count))
        report.summary.maxDetectMsPerPhoto = detectMs.max() ?? 0

        // The `qr` section of the newest imaging parity file, the rest of the file byte for byte as it was.
        let name = try #require(
            FileManager.default.contentsOfDirectory(atPath: results.path)
                .filter { $0.hasPrefix(parityPrefix) && $0.hasSuffix(".json") }.sorted().last,
            "no \(parityPrefix)*.json in eval/results: run ImagingParityTests first"
        )
        let out = results.appendingPathComponent(name)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let original = try Data(contentsOf: out)
        guard case .object(var file) = try JSONDecoder().decode(JSONValue.self, from: original) else {
            Issue.record("\(name) is not a JSON object")
            return
        }
        try #require(try encoder.encode(JSONValue.object(file)) + Data("\n".utf8) == original, "\(name) would not be written back as it is")
        file["qr"] = try JSONDecoder().decode(JSONValue.self, from: encoder.encode(report))
        try (encoder.encode(JSONValue.object(file)) + Data("\n".utf8)).write(to: out)

        print("qr parity: \(line(report.summary)) → \(name)")
        for d in report.differences { print("qr parity difference: \(d.photo): web \(d.web), ios \(d.ios)") }

        #expect(report.summary.photos == batch.photos.count)
        #expect(report.summary.bothQr == batch.photos.count, "\(report.differences.count) photos differ, see \(name)")
        #expect(report.summary.rightSeat == batch.photos.count)
    }
}
