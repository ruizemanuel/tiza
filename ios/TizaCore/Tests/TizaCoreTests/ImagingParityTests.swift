import CoreGraphics
import Foundation
import ImageIO
import Testing
import TizaCore

// Parity of rectifyFromDetections with the web on the 184 photos of sets D and B: the batch mode of /lab/slip wrote
// eval/results/DB-crops-web-lote-2026-11-21.json. Each photo is decoded with ImageIO (no EXIF orientation) and
// rectified from the QR corners the web detected, so the comparison measures the rectification, not the detector. It
// writes eval/results/DB-crops-ios-parity-<date>.json. Only with TIZA_PARITY=1, in release:
// `TIZA_PARITY=1 swift test -c release --filter ImagingParityTests`.

private let webBatchName = "DB-crops-web-lote-2026-11-21.json"
private let photoDirs = ["eval/sets/D/photos", "eval/sets/B/photos"]
/// Largest distance, in slip mm, between a box corner projected with the Swift matrix and with the web's.
private let cornerToleranceMm = 0.1

// Known decoding differences, measured on 2026-11-22: photo → the exact set of fields that differ from the web
// ("corners": the photo is exempt from the 0.1 mm corner limit). All are iPhone 16 photos with a Display P3 profile. The
// difference comes from decoding the JPEG and converting P3 to sRGB (ImageIO and ColorSync here, the browser on the
// web), not from the port: the web's TypeScript run on the same RGBA bytes Swift decoded gave the same fields and a
// bit-identical final matrix on 184 of 184 photos (see `samePixelsCrossCheck`). These photos sit at decision
// boundaries of the edge measurement, so the table may need updating on another macOS or ImageIO version. The test
// fails if a photo outside the table differs, or if a pinned photo's differing fields are not exactly its set (a new
// field differs, or one no longer does: the table is stale).
private let knownDecodingDifferences: [String: Set<String>] = [
    "iphone16-5.jpg": ["boxFit"],
    "iphone16-6.jpg": ["boxesUsed", "boxFit"],
    "iphone16-10.jpg": ["boxesUsed", "boxFit"],
    "iphone16-buena-1.jpg": ["refined", "boxesUsed", "boxFit", "cropFlags", "corners"],
    "iphone16-mala-9.jpg": ["boxesUsed", "boxFit"],
    "iphone16-mala-10.jpg": ["refined", "boxesUsed", "boxFit", "cropFlags", "corners"],
    "iphone16-mala-13.jpg": ["boxFit"],
    "iphone16-mala-35.jpg": ["boxFit"],
    "iphone16-mala-39.jpg": ["boxFit"],
]

/// The one-time check behind the table, recorded as it was run.
private let samePixelsCrossCheck = ParityReport.CrossCheck(
    date: "2026-11-22",
    method: "Swift dumped the RGBA bytes it decoded with ImageIO for each photo, and the web's rectifyFromDetections "
        + "(TypeScript, vitest) was run on those same bytes and compared with Swift's result.",
    photos: 184,
    fieldsEqual: 184,
    finalMatrixBitIdentical: 184,
    note: "One-time check: it is not reproducible from the repository without a Node step."
)

private struct WebBatch: Decodable {
    struct Point: Decodable { let x: Double; let y: Double }
    struct Qr: Decodable { let text: String; let corners: [Point] }
    struct Edge: Decodable { let left: Double?; let right: Double?; let top: Double?; let bottom: Double? }
    struct Edges: Decodable { let boxes: [Edge] }
    struct Raw: Decodable { let slipToImage: [Double]; let boxEdges: Edges? }
    struct Refinement: Decodable {
        let refined: Bool
        let boxesUsed: [Int]
        let vertices: Int
        let reason: String?
        let pass: Int?
        let rejected: Int?
    }
    struct Refined: Decodable {
        let refinement: Refinement
        let boxFit: [BoxFit]
        let cropFlags: [Bool]
        let slipToImage: [Double]
        let boxEdges: Edges?
    }
    struct Photo: Decodable {
        let photo: String
        let width: Int?
        let height: Int?
        let qr: [Qr]
        let ok: Bool
        let scalePxPerMm: Double?
        let raw: Raw?
        let refined: Refined?
    }
    let boxCount: Int
    let photos: [Photo]
}

private struct ParityReport: Encodable {
    struct Matches: Encodable {
        var ok = 0
        var refined = 0
        var boxesUsed = 0
        var boxFit = 0
        var cropFlags = 0
        /// Photos whose 4 × boxCount box corners are all within `toleranceMm` of the web's.
        var corners = 0
    }
    /// A pinned photo of `knownDecodingDifferences`: its pinned fields and the fields that differ in this run.
    struct KnownDifference: Encodable {
        let photo: String
        let pinnedFields: [String]
        let observedFields: [String]
    }
    struct CrossCheck: Encodable {
        let date: String
        let method: String
        let photos: Int
        let fieldsEqual: Int
        let finalMatrixBitIdentical: Int
        let note: String
    }
    /// Strict counts: every photo is compared, the pinned ones included.
    struct Summary: Encodable {
        var photos = 0
        /// Photos whose ImageIO size equals the web's.
        var sizeMatches = 0
        /// Photos whose QR fit (matchSlip) is bit-identical to the web's `raw.slipToImage`.
        var qrFitIdentical = 0
        var matches = Matches()
        /// Photos with some difference in `ok`, `refined`, `boxesUsed`, `boxFit`, `cropFlags` or the corners.
        var photosWithDifferences = 0
        var worstCornerMm = 0.0
        var worstCornerPhoto = ""
        /// The same over the photos outside `knownDecodingDifferences`.
        var worstCornerMmOutsideKnownDifferences = 0.0
        /// Mean and largest time of `rectifyFromDetections`, without decoding.
        var msPerPhoto = 0.0
        var maxMsPerPhoto = 0.0
        /// Mean time of decoding the JPEG with ImageIO and drawing it into a PixelBuffer.
        var decodeMsPerPhoto = 0.0
        var knownDecodingDifferences: [KnownDifference] = []
        var samePixelsCrossCheck: CrossCheck
    }
    struct Difference: Encodable {
        let photo: String
        let field: String
        let web: String
        let ios: String
    }
    /// For a photo with differences: an edge that one side measures and the other leaves null, when Swift measures it
    /// with the web's own matrix (`qr`: the QR fit, the first pass of the refinement; `final`: the web's final matrix),
    /// so that only the decoded pixels differ.
    struct EdgeFlip: Encodable {
        let photo: String
        let matrix: String
        let box: Int
        let edge: String
        let web: Double?
        let ios: Double?

        func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(photo, forKey: .photo)
            try c.encode(matrix, forKey: .matrix)
            try c.encode(box, forKey: .box)
            try c.encode(edge, forKey: .edge)
            try c.encode(web, forKey: .web)
            try c.encode(ios, forKey: .ios)
        }
        enum CodingKeys: String, CodingKey { case photo, matrix, box, edge, web, ios }
    }
    let kind = "slip-parity"
    let layoutId = "T1"
    let createdAt: String
    let webBatch: String
    let boxCount: Int
    let toleranceMm: Double
    var summary: Summary
    var differences: [Difference] = []
    var edgeFlips: [EdgeFlip] = []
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

private func decodeJpeg(_ url: URL) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

private func ms(_ d: Duration) -> Double {
    Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
}

private func text(_ v: some Encodable) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(v)).flatMap { String(data: $0, encoding: .utf8) } ?? "?"
}

/// A refinement outcome in one line, the same for both sides.
private func outcome(refined: Bool, reason: String?, pass: Int?, vertices: Int, rejected: Int?, boxesUsed: [Int]) -> String {
    refined
        ? "refined: \(vertices) vertices, \(rejected ?? 0) rejected, boxes \(text(boxesUsed))"
        : "not refined: \(reason ?? "?") in pass \(pass ?? 0), \(vertices) vertices, boxes \(text(boxesUsed))"
}

private func localDate() -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: .now)
    return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
}

/// The edges that Swift, measuring `photo` with `matrix`, and the web (`web`) disagree on being measured.
private func edgeFlips(_ photoName: String, _ label: String, _ photo: PixelBuffer, _ matrix: [Double], _ web: WebBatch.Edges, _ boxCount: Int)
    -> [ParityReport.EdgeFlip]
{
    let ios = measureBoxEdges(photo, matrix, boxCount: boxCount)
    return zip(ios.boxes, web.boxes).enumerated().flatMap { k, pair in
        let (i, w) = pair
        return zip(["left", "right", "top", "bottom"], zip([i.left, i.right, i.top, i.bottom], [w.left, w.right, w.top, w.bottom]))
            .compactMap { edge, values in
                (values.0 == nil) == (values.1 == nil)
                    ? nil : ParityReport.EdgeFlip(photo: photoName, matrix: label, box: k + 1, edge: edge, web: values.1, ios: values.0)
            }
    }
}

@Suite struct ImagingParityTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["TIZA_PARITY"] == "1"))
    func rectificationMatchesTheWebBatch() throws {
        let root = try repoRoot()
        let batch = try JSONDecoder().decode(WebBatch.self, from: Data(contentsOf: root.appendingPathComponent("eval/results/\(webBatchName)")))
        let corners = try SlipLayout.t1.boxRects(count: batch.boxCount).flatMap { b in
            [CGPoint(x: b.minX, y: b.minY), CGPoint(x: b.maxX, y: b.minY), CGPoint(x: b.maxX, y: b.maxY), CGPoint(x: b.minX, y: b.maxY)]
        }
        var report = ParityReport(
            createdAt: Date.now.ISO8601Format(), webBatch: webBatchName, boxCount: batch.boxCount, toleranceMm: cornerToleranceMm,
            summary: .init(samePixelsCrossCheck: samePixelsCrossCheck)
        )
        var rectifyMs: [Double] = []
        var decodeMs: [Double] = []

        /// Compares one photo, appending its differences; returns its worst corner distance, nil if not compared.
        func compare(_ p: WebBatch.Photo) throws -> Double? {
            func differ(_ field: String, _ web: String, _ ios: String) {
                report.differences.append(.init(photo: p.photo, field: field, web: web, ios: ios))
            }
            let url = try #require(
                photoDirs.map { root.appendingPathComponent("\($0)/\(p.photo)") }.first { FileManager.default.fileExists(atPath: $0.path) },
                "no file for \(p.photo)"
            )
            var photo: PixelBuffer?
            decodeMs.append(ms(ContinuousClock().measure {
                photo = autoreleasepool { decodeJpeg(url).flatMap(PixelBuffer.init(cgImage:)) }
            }))
            let decoded = try #require(photo, "ImageIO could not decode \(p.photo)")
            guard decoded.width == p.width, decoded.height == p.height else {
                differ("size", "\(p.width ?? -1)x\(p.height ?? -1)", "\(decoded.width)x\(decoded.height)")
                return nil
            }
            report.summary.sizeMatches += 1

            let detections = p.qr.map { q in QrDetection(text: q.text, corners: q.corners.map { CGPoint(x: $0.x, y: $0.y) }) }
            if let qr = try? matchSlip(layout: .t1, detections: detections).get(), qr.slipToImage == p.raw?.slipToImage {
                report.summary.qrFitIdentical += 1
            }
            var result: Result<RectifiedSlip, RectifyFailure>?
            rectifyMs.append(ms(ContinuousClock().measure {
                result = rectifyFromDetections(decoded, detections: detections, boxCount: batch.boxCount)
            }))
            let rectified = try #require(result)
            let slip = try? rectified.get()
            if (slip != nil) == p.ok { report.summary.matches.ok += 1 } else { differ("ok", "\(p.ok)", "\(rectified)") }
            guard let slip, let web = p.refined, let scale = p.scalePxPerMm else { return nil }

            let refined: Bool
            let boxesUsed: [Int]
            let iosOutcome: String
            switch slip.refinement {
            case .refined(_, _, let used, let vertices, let rejected)?:
                (refined, boxesUsed) = (true, used)
                iosOutcome = outcome(refined: true, reason: nil, pass: nil, vertices: vertices, rejected: rejected, boxesUsed: used)
            case .notRefined(let reason, let pass, let vertices, let used)?:
                (refined, boxesUsed) = (false, used)
                iosOutcome = outcome(refined: false, reason: reason.rawValue, pass: pass, vertices: vertices, rejected: nil, boxesUsed: used)
            case nil:
                differ("refined", "attempted", "not attempted")
                return nil
            }
            let w = web.refinement
            let webOutcome = outcome(refined: w.refined, reason: w.reason, pass: w.pass, vertices: w.vertices, rejected: w.rejected, boxesUsed: w.boxesUsed)
            if refined == w.refined { report.summary.matches.refined += 1 } else { differ("refined", webOutcome, iosOutcome) }
            if boxesUsed == w.boxesUsed { report.summary.matches.boxesUsed += 1 } else { differ("boxesUsed", webOutcome, iosOutcome) }
            if slip.boxFit == web.boxFit { report.summary.matches.boxFit += 1 } else { differ("boxFit", text(web.boxFit), text(slip.boxFit)) }
            if slip.cropFlags == web.cropFlags { report.summary.matches.cropFlags += 1 } else {
                differ("cropFlags", text(web.cropFlags), text(slip.cropFlags))
            }

            var worst = 0.0
            var worstCorner = 0
            for (i, c) in corners.enumerated() {
                let a = applyHomography(slip.slipToImage, c)
                let b = applyHomography(web.slipToImage, c)
                let d = hypot(Double(a.x - b.x), Double(a.y - b.y)) / scale
                if !(d <= worst) { (worst, worstCorner) = (d, i) }
            }
            if worst <= cornerToleranceMm { report.summary.matches.corners += 1 } else {
                let names = ["TL", "TR", "BR", "BL"]
                differ("corners", "≤ \(cornerToleranceMm) mm", String(format: "%.4f mm at box %d %@", worst, worstCorner / 4 + 1, names[worstCorner % 4]))
            }

            if report.differences.last?.photo == p.photo {
                if let raw = p.raw, let edges = raw.boxEdges {
                    report.edgeFlips += edgeFlips(p.photo, "qr", decoded, raw.slipToImage, edges, batch.boxCount)
                }
                if let edges = web.boxEdges {
                    report.edgeFlips += edgeFlips(p.photo, "final", decoded, web.slipToImage, edges, batch.boxCount)
                }
            }
            return worst
        }

        /// What does not match the pinned table: a photo outside it that differs, or a pinned photo whose differing
        /// fields are not exactly its set.
        var unexpected: [String] = []
        for p in batch.photos {
            report.summary.photos += 1
            let before = report.differences.count
            let worst = try compare(p)
            let fields = Set(report.differences[before...].map(\.field))
            if !fields.isEmpty { report.summary.photosWithDifferences += 1 }
            if let worst, !(worst <= report.summary.worstCornerMm) { (report.summary.worstCornerMm, report.summary.worstCornerPhoto) = (worst, p.photo) }
            if let pinned = knownDecodingDifferences[p.photo] {
                report.summary.knownDecodingDifferences.append(.init(photo: p.photo, pinnedFields: pinned.sorted(), observedFields: fields.sorted()))
                if fields != pinned { unexpected.append("\(p.photo): pinned \(pinned.sorted()), differs in \(fields.sorted())") }
            } else {
                if let worst { report.summary.worstCornerMmOutsideKnownDifferences = max(report.summary.worstCornerMmOutsideKnownDifferences, worst) }
                if !fields.isEmpty { unexpected.append("\(p.photo): not pinned, differs in \(fields.sorted())") }
            }
        }
        let seen = Set(batch.photos.map(\.photo))
        for photo in knownDecodingDifferences.keys.sorted() where !seen.contains(photo) {
            unexpected.append("\(photo): pinned but not in \(webBatchName)")
        }
        report.summary.msPerPhoto = rectifyMs.reduce(0, +) / Double(max(1, rectifyMs.count))
        report.summary.maxMsPerPhoto = rectifyMs.max() ?? 0
        report.summary.decodeMsPerPhoto = decodeMs.reduce(0, +) / Double(max(1, decodeMs.count))

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let out = root.appendingPathComponent("eval/results/DB-crops-ios-parity-\(localDate()).json")
        try (encoder.encode(report) + Data("\n".utf8)).write(to: out)
        var printed = report.summary
        printed.knownDecodingDifferences = []
        print("parity: \(text(printed))")
        for d in report.differences { print("parity difference: \(d.photo) \(d.field): web \(d.web), ios \(d.ios)") }
        for f in report.edgeFlips {
            print("parity edge flip: \(f.photo) \(f.matrix) box \(f.box) \(f.edge): web \(f.web.map { "\($0)" } ?? "null"), ios \(f.ios.map { "\($0)" } ?? "null")")
        }
        for u in unexpected { print("parity unexpected: \(u)") }

        #expect(report.summary.photos == batch.photos.count)
        #expect(report.summary.sizeMatches == batch.photos.count)
        #expect(unexpected.isEmpty, "\(unexpected.count) photos off the pinned table, see \(out.lastPathComponent)")
        #expect(report.summary.worstCornerMmOutsideKnownDifferences <= cornerToleranceMm)
    }
}
