import CoreGraphics
import Foundation
import Testing
import TizaCore

// The vectors in `Vectors/` are a copy of `shared/vectors` (`npm run vectors:sync`): they are the contract
// with the TypeScript reference implementation.

private func loadVectors<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Vectors"))
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

/// Swift's `String ==` accepts canonical equivalence; the vectors are compared scalar by scalar.
private func sameScalars(_ a: String, _ b: String) -> Bool {
    Array(a.unicodeScalars) == Array(b.unicodeScalars)
}

private func escaped(_ s: String?) -> String {
    guard let s else { return "null" }
    return "\"" + s.unicodeScalars.map { $0.isASCII && $0.value >= 0x20 ? String($0) : String(format: "\\u{%04X}", $0.value) }.joined() + "\""
}

private func distance(_ a: CGPoint, _ b: CGPoint) -> Double {
    hypot(Double(a.x - b.x), Double(a.y - b.y))
}

private struct PointJSON: Decodable {
    let x: Double
    let y: Double
    var point: CGPoint { CGPoint(x: x, y: y) }
}

// MARK: - Normalization

private struct NormalizeVector: Decodable {
    struct Expect: Decodable {
        let kind: String
        let canonical: String?
        let raw: String?
    }
    let type: String
    let raw: String?
    let expect: Expect
}

@Test func normalizeAnswerMatchesSharedVectors() throws {
    let vectors: [NormalizeVector] = try loadVectors("normalize")
    #expect(!vectors.isEmpty)
    for v in vectors {
        let type = try #require(AnswerType(rawValue: v.type), "tipo desconocido: \(v.type)")
        let got = normalizeAnswer(type, v.raw)
        let label = Comment(rawValue: "\(v.type) \(escaped(v.raw)) dio \(got)")
        switch (v.expect.kind, got) {
        case ("blank", .blank):
            break
        case ("value", .value(let canonical)):
            #expect(sameScalars(canonical, try #require(v.expect.canonical)), label)
        case ("invalid", .invalid(let raw)):
            #expect(sameScalars(raw, try #require(v.expect.raw)), label)
        default:
            Issue.record("se esperaba \(v.expect.kind): \(label)")
        }
    }

    // sameReading: an invalid never matches, not even itself.
    let invalid = normalizeAnswer(.word, "gato negro")
    #expect(invalid == .invalid("gato negro"))
    #expect(!sameReading(invalid, invalid))
    #expect(sameReading(.blank, .blank))
    #expect(sameReading(normalizeAnswer(.decimal, "3,25"), normalizeAnswer(.decimal, "3.25")))
    #expect(!sameReading(.blank, normalizeAnswer(.integer, "7")))
    #expect(!sameReading(normalizeAnswer(.integer, "7"), normalizeAnswer(.integer, "8")))
}

// MARK: - QR payload

private struct QrVector: Decodable {
    struct Expect: Decodable {
        let layoutId: String
        let ticketId: String
        let seat: Int
        let corner: String
    }
    let text: String
    let expect: Expect?
}

@Test func decodeQrMatchesSharedVectors() throws {
    let vectors: [QrVector] = try loadVectors("qr")
    #expect(!vectors.isEmpty)
    for v in vectors {
        let got = decodeQr(v.text)
        let label = Comment(rawValue: "decodeQr \(escaped(v.text))")
        guard let expect = v.expect else {
            #expect(got == nil, label)
            continue
        }
        #expect(expect.layoutId == "T1", label)
        let corner = try #require(QrPayload.Corner(rawValue: expect.corner), label)
        #expect(got == QrPayload(ticketId: expect.ticketId, seat: expect.seat, corner: corner), label)
    }
}

// MARK: - Homography

private struct HomographyVector: Decodable {
    struct Pair: Decodable {
        let from: PointJSON
        let to: PointJSON
    }
    let name: String
    let pairs: [Pair]
    let query: PointJSON
    let expect: PointJSON
    let tolerance: Double
}

@Test func homographyMatchesSharedVectors() throws {
    let vectors: [HomographyVector] = try loadVectors("homography")
    #expect(!vectors.isEmpty)
    for v in vectors {
        let h = try solveHomography(v.pairs.map { (from: $0.from.point, to: $0.to.point) })
        #expect(h.count == 9)
        let error = distance(applyHomography(h, v.query.point), v.expect.point)
        #expect(error < v.tolerance, "\(v.name): error \(error) px, tolerancia \(v.tolerance)")
    }

    // Requires at least 4 pairs.
    let mm = SlipLayout.t1.qrCorners(.a)
    #expect(throws: (any Error).self) {
        try solveHomography(mm.prefix(3).map { (from: $0, to: $0) })
    }
}

// MARK: - Layout T1

@Test func layoutT1PlacesBoxes() throws {
    let layout = SlipLayout.t1
    #expect(try layout.boxRects(count: 5) == [
        CGRect(x: 8, y: 69, width: 32, height: 22), CGRect(x: 42, y: 69, width: 32, height: 22),
        CGRect(x: 76, y: 69, width: 32, height: 22), CGRect(x: 110, y: 69, width: 32, height: 22),
        CGRect(x: 144, y: 69, width: 32, height: 22),
    ])
    #expect(try layout.boxRects(count: 3).count == 3)
    #expect(throws: (any Error).self) { try layout.boxRects(count: 6) }
    #expect(throws: (any Error).self) { try layout.boxRects(count: 0) }

    // The boxes view does not touch prompts or QR codes.
    let view = try layout.boxesViewRect(count: 5)
    #expect(view == CGRect(x: 6, y: 63, width: 172, height: 30))
    #expect(view.minY >= layout.questions.maxY)
    #expect(view.maxX < layout.qrB.x - 3)
    #expect(throws: (any Error).self) { try layout.boxesViewRect(count: 6) }
    #expect(throws: (any Error).self) { try layout.boxesViewRect(count: 0) }

    // QR code corners in the order TL, TR, BR, BL.
    #expect(layout.qrCorners(.a) == [CGPoint(x: 8, y: 8), CGPoint(x: 26, y: 8), CGPoint(x: 26, y: 26), CGPoint(x: 8, y: 26)])
    #expect(layout.qrCorners(.b)[2] == CGPoint(x: 202, y: 91))
}

// MARK: - matchSlip (the tests of shared/test/matchSlip.test.ts)

private let layout = SlipLayout.t1
private let truth: [Double] = [14, 0, 100, 0, 14, 200, 0, 0, 1]

private func det(_ text: String, _ corner: QrPayload.Corner, through h: [Double] = truth) -> QrDetection {
    QrDetection(text: text, corners: layout.qrCorners(corner).map { applyHomography(h, $0) })
}

private func withCorners(_ d: QrDetection, _ corners: [CGPoint]) -> QrDetection {
    QrDetection(text: d.text, corners: corners)
}

/// Corners in another order: `rotate(d, 1)` gives [TR, BR, BL, TL]; `rotate(d, 2)`, [BR, BL, TL, TR].
private func rotate(_ d: QrDetection, _ k: Int) -> QrDetection {
    withCorners(d, d.corners.indices.map { d.corners[($0 + k) % 4] })
}

private func collapse(_ d: QrDetection) -> QrDetection {
    withCorners(d, d.corners.map { _ in CGPoint(x: 500, y: 500) })
}

/// The same noise as the vector 'tolera un píxel de ruido en las esquinas' (tolerates one pixel of noise in the
/// corners), A and then B.
private let noise: [Double] = [0.8, -0.6, 0.3, -0.9, 0.5, 0.7, -0.4, 0.2]

private func noisy(_ d: QrDetection, _ first: Int) -> QrDetection {
    withCorners(d, d.corners.enumerated().map { i, p in CGPoint(x: p.x + noise[first + i], y: p.y - noise[first + i]) })
}

private func failure(_ detections: [QrDetection]) -> MatchFailure? {
    if case .failure(let reason) = matchSlip(layout: layout, detections: detections) { return reason }
    return nil
}

@Test func matchSlipBehavesLikeTheReference() throws {
    let a17 = det("T1:TEST0001:17:A", .a)
    let b17 = det("T1:TEST0001:17:B", .b)

    // Accepts a slip with its two QR codes.
    let accepted = try matchSlip(layout: layout, detections: [a17, b17]).get()
    #expect(accepted.ticketId == "TEST0001")
    #expect(accepted.seat == 17)
    #expect(accepted.slipToImage.count == 9)
    #expect(distance(applyHomography(accepted.slipToImage, CGPoint(x: 0, y: 0)), CGPoint(x: 100, y: 200)) < 5e-7)

    // Rejections, in the reference's order.
    let b17ThreeCorners = withCorners(b17, Array(b17.corners.prefix(3)))
    let a17NaN = withCorners(a17, [CGPoint(x: Double.nan, y: a17.corners[0].y)] + a17.corners.dropFirst())
    // In TypeScript they are a detection without `corners` and a `null` corner; in Swift the types do not
    // allow them, so their equivalents are tested: no corners and a corner without coordinates.
    let b17NoCorners = withCorners(b17, [])
    let a17NullCorner = withCorners(a17, [CGPoint(x: Double.nan, y: Double.nan)] + a17.corners.dropFirst())
    let a17Infinite = withCorners(a17, [CGPoint(x: Double.infinity, y: a17.corners[0].y)] + a17.corners.dropFirst())
    let rejections: [(MatchFailure, [QrDetection])] = [
        (.noQr, []),
        (.badPayload, [det("https://example.com", .a)]),
        (.oneQr, [a17]),
        (.oneQr, [a17, a17]),
        (.multipleSlips, [a17, det("T1:TEST0001:18:B", .b)]),
        (.multipleSlips, [a17, b17, det("T1:TEST0001:18:A", .a)]),
        (.multipleSlips, [a17, a17, b17]),
        (.badGeometry, [a17, b17ThreeCorners]),
        (.badGeometry, [a17NaN, b17]),
        (.badGeometry, [a17, rotate(b17, 1)]),
        (.badGeometry, [rotate(a17, 2), rotate(b17, 2)]),
        (.badGeometry, [collapse(a17), collapse(b17)]),
        (.badGeometry, [collapse(a17), b17]),
        (.badGeometry, [a17, b17NoCorners]),
        (.badGeometry, [a17NullCorner, b17]),
        (.badGeometry, [a17Infinite, b17]),
    ]
    for (index, (reason, detections)) in rejections.enumerated() {
        #expect(failure(detections) == reason, "rechazo \(index): se esperaba \(reason.rawValue)")
    }

    // Ignores a foreign QR code if the slip has its two QR codes.
    let withForeign = try matchSlip(layout: layout, detections: [det("https://example.com", .a), a17, b17]).get()
    #expect(withForeign.seat == 17)

    // With exact detections the residual is almost zero.
    #expect(accepted.residualPx < 1e-6)

    // Accepts one pixel of noise in the corners.
    let noisyMatch = try matchSlip(layout: layout, detections: [noisy(a17, 0), noisy(b17, 4)]).get()
    #expect(noisyMatch.residualPx < 3)

    // Straightens the upside-down photo to the same slip.
    let rot180: [Double] = [-14, 0, 3060, 0, -14, 1500, 0, 0, 1]
    let flipped = try matchSlip(
        layout: layout,
        detections: [det("T1:TEST0001:17:B", .b, through: rot180), det("T1:TEST0001:17:A", .a, through: rot180)]
    ).get()
    #expect(flipped.ticketId == "TEST0001")
    #expect(flipped.seat == 17)
    #expect(distance(applyHomography(flipped.slipToImage, CGPoint(x: 8, y: 69)), CGPoint(x: 2948, y: 534)) < 5e-7)
}
