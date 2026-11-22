import CoreGraphics
import Foundation

// Port de shared/src/layout/matchSlip.ts.

/// Un QR detectado en la foto. `corners` son las esquinas del símbolo en su propio orden TL, TR, BR, BL,
/// en píxeles de la foto con el eje Y hacia abajo. Ese orden es lo que endereza una foto girada.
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
    /// Homografía de mm de la tira a píxeles de la foto, 9 valores por filas.
    public let slipToImage: [Double]
    /// Mayor distancia, en píxeles de la foto, entre una esquina detectada y su esquina del diseño proyectada.
    public let residualPx: Double
    /// The 8 pairs that were fitted: the 4 corners of A and then those of B (TL, TR, BR, BL). The refinement with the
    /// printed box edges fits them again.
    public let correspondences: [Correspondence]
}

/// Tope grueso de `residualPx / escala`, en mm de la tira: igual a `cropInset`; con más, el recorte pisa el borde impreso.
public let maxResidualMm = 1.5

/// Suma de los 4 lados TL→TR→BR→BL→TL, en píxeles.
private func perimeter(_ c: [CGPoint]) -> Double {
    var s = 0.0
    for i in 0..<4 { s += hypot(Double(c[(i + 1) % 4].x - c[i].x), Double(c[(i + 1) % 4].y - c[i].y)) }
    return s
}

private func hasFourFiniteCorners(_ d: QrDetection) -> Bool {
    d.corners.count == 4 && d.corners.allSatisfy { $0.x.isFinite && $0.y.isFinite }
}

/// Reconoce la tira de una foto a partir de sus dos QR. Los datos de una detección nunca hacen
/// fallar la llamada: se rechazan con `.badGeometry`.
public func matchSlip(layout: SlipLayout, detections: [QrDetection]) -> Result<SlipMatch, MatchFailure> {
    if detections.isEmpty { return .failure(.noQr) }
    // Las cargas inválidas (QR ajenos) se ignoran.
    let read = detections.compactMap { d in decodeQr(d.text).map { (payload: $0, detection: d) } }
    guard let first = read.first?.payload else { return .failure(.badPayload) }

    // Un solo grupo (ticketId, seat); si no, hay más de una tira.
    if read.contains(where: { $0.payload.ticketId != first.ticketId || $0.payload.seat != first.seat }) {
        return .failure(.multipleSlips)
    }
    let a = read.filter { $0.payload.corner == .a }.map(\.detection)
    let b = read.filter { $0.payload.corner == .b }.map(\.detection)
    if a.isEmpty || b.isEmpty { return .failure(.oneQr) }
    // Una esquina repetida son dos copias de la misma tira: no se elige una.
    if a.count > 1 || b.count > 1 { return .failure(.multipleSlips) }

    guard hasFourFiniteCorners(a[0]), hasFourFiniteCorners(b[0]) else { return .failure(.badGeometry) }
    // Escala de la foto, en píxeles por mm, medida con los 8 lados detectados.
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
        // `max` de Swift no propaga NaN como `Math.max`: se revisa cada distancia.
        guard distance.isFinite else { return .failure(.badGeometry) }
        residualPx = max(residualPx, distance)
    }
    // Tope grueso: esquinas en otro orden o colapsadas, no ruido.
    if residualPx / scale > maxResidualMm { return .failure(.badGeometry) }
    return .success(SlipMatch(
        ticketId: first.ticketId, seat: first.seat, slipToImage: slipToImage, residualPx: residualPx,
        correspondences: pairs.map { Correspondence(from: $0.from, to: $0.to) }
    ))
}
