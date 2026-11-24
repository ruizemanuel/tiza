import CoreGraphics
import Foundation

// Port of shared/src/layout/matchSlip.ts.

/// A QR code detected in the photo. `corners` are the corners of the symbol in its own order TL, TR, BR, BL,
/// in photo pixels with the Y axis pointing down. That order is what straightens a rotated photo.
public struct QrDetection: Sendable {
    public let text: String
    public let corners: [CGPoint]

    public init(text: String, corners: [CGPoint]) {
        self.text = text
        self.corners = corners
    }
}

public enum MatchFailure: String, Error, Sendable {
    case noQr = "no_qr"
    case badPayload = "bad_payload"
    case oneQr = "one_qr"
    case multipleSlips = "multiple_slips"
    case badGeometry = "bad_geometry"
}

/// A pair of the fit: a slip point in mm and where it is in the photo, in pixels.
public struct Correspondence: Equatable, Sendable {
    public var from: CGPoint
    public var to: CGPoint

    public init(from: CGPoint, to: CGPoint) {
        self.from = from
        self.to = to
    }
}

public struct SlipMatch: Sendable {
    public let ticketId: String
    public let seat: Int
    /// Homography from slip mm to photo pixels, 9 values by rows.
    public let slipToImage: [Double]
    /// Largest distance, in photo pixels, between a detected corner and its projected layout corner.
    public let residualPx: Double
    /// The 8 pairs that were fitted: the 4 corners of A and then those of B (TL, TR, BR, BL). The refinement with the
    /// printed box edges fits them again.
    public let correspondences: [Correspondence]
}

/// Coarse cap on `residualPx / scale`, in slip mm: equal to `cropInset`; with more, the crop covers the printed border.
public let maxResidualMm = 1.5

/// Sum of the 4 sides TL→TR→BR→BL→TL, in pixels.
private func perimeter(_ c: [CGPoint]) -> Double {
    var s = 0.0
    for i in 0..<4 { s += hypot(Double(c[(i + 1) % 4].x - c[i].x), Double(c[(i + 1) % 4].y - c[i].y)) }
    return s
}

private func hasFourFiniteCorners(_ d: QrDetection) -> Bool {
    d.corners.count == 4 && d.corners.allSatisfy { $0.x.isFinite && $0.y.isFinite }
}

/// Recognizes the slip in a photo from its two QR codes. The data of a detection never makes
/// the call fail: it is rejected with `.badGeometry`.
public func matchSlip(layout: SlipLayout, detections: [QrDetection]) -> Result<SlipMatch, MatchFailure> {
    if detections.isEmpty { return .failure(.noQr) }
    // Invalid payloads (foreign QR codes) are ignored.
    let read = detections.compactMap { d in decodeQr(d.text).map { (payload: $0, detection: d) } }
    guard let first = read.first?.payload else { return .failure(.badPayload) }

    // A single group (ticketId, seat); otherwise there is more than one slip.
    if read.contains(where: { $0.payload.ticketId != first.ticketId || $0.payload.seat != first.seat }) {
        return .failure(.multipleSlips)
    }
    let a = read.filter { $0.payload.corner == .a }.map(\.detection)
    let b = read.filter { $0.payload.corner == .b }.map(\.detection)
    if a.isEmpty || b.isEmpty { return .failure(.oneQr) }
    // A repeated corner means two copies of the same slip: none is chosen.
    if a.count > 1 || b.count > 1 { return .failure(.multipleSlips) }

    guard hasFourFiniteCorners(a[0]), hasFourFiniteCorners(b[0]) else { return .failure(.badGeometry) }
    // Scale of the photo, in pixels per mm, measured with the 8 detected sides.
    let scale = (perimeter(a[0].corners) + perimeter(b[0].corners)) / (8 * layout.qrSize)
    guard scale.isFinite, scale > 0 else { return .failure(.badGeometry) }

    let pairs =
        zip(layout.qrCorners(.a), a[0].corners).map { (from: $0, to: $1) }
        + zip(layout.qrCorners(.b), b[0].corners).map { (from: $0, to: $1) }
    guard let slipToImage = try? solveHomography(pairs) else { return .failure(.badGeometry) }

    var residualPx = 0.0
    for pair in pairs {
        let p = applyHomography(slipToImage, pair.from)
        let distance = hypot(Double(p.x - pair.to.x), Double(p.y - pair.to.y))
        // Swift's `max` does not propagate NaN like `Math.max`: each distance is checked.
        guard distance.isFinite else { return .failure(.badGeometry) }
        residualPx = max(residualPx, distance)
    }
    // Coarse cap: corners in another order or collapsed, not noise.
    if residualPx / scale > maxResidualMm { return .failure(.badGeometry) }
    return .success(SlipMatch(
        ticketId: first.ticketId, seat: first.seat, slipToImage: slipToImage, residualPx: residualPx,
        correspondences: pairs.map { Correspondence(from: $0.from, to: $0.to) }
    ))
}
