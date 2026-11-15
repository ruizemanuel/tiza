import CoreGraphics

// Port de shared/src/layout/layout.ts. Medidas en milímetros, con el origen arriba a la izquierda de la tira.

public enum LayoutError: Error, Equatable, Sendable {
    /// La cantidad de casilleros está fuera de `1...maxBoxes`.
    case boxCountOutOfRange(Int)
}

public struct SlipLayout: Sendable {
    /// Fila de casilleros: el primero empieza en (`x0`, `y`) y cada uno está `pitch` mm a la derecha del anterior.
    public struct BoxRow: Sendable {
        public let x0: Double
        public let y: Double
        public let width: Double
        public let height: Double
        public let pitch: Double
        /// Línea base del rótulo de cada casillero.
        public let labelY: Double
    }

    public let id: String
    public let pageSize: CGSize
    public let slipsPerPage: Int
    public let slipSize: CGSize
    /// Lado del símbolo QR, sin zona de silencio.
    public let qrSize: Double
    /// Esquina de arriba a la izquierda de cada QR.
    public let qrA: CGPoint
    public let qrB: CGPoint
    public let header: CGRect
    public let questions: CGRect
    public let box: BoxRow
    public let maxBoxes: Int
    /// mm hacia adentro del borde del casillero al recortarlo.
    public let cropInset: Double

    /// A4 vertical con tres tiras por página.
    public static let t1 = SlipLayout(
        id: "T1",
        pageSize: CGSize(width: 210, height: 297),
        slipsPerPage: 3,
        slipSize: CGSize(width: 210, height: 99),
        qrSize: 18,
        qrA: CGPoint(x: 8, y: 8),
        qrB: CGPoint(x: 184, y: 73),
        header: CGRect(x: 32, y: 8, width: 170, height: 14),
        questions: CGRect(x: 8, y: 30, width: 194, height: 30),
        box: BoxRow(x0: 8, y: 69, width: 32, height: 22, pitch: 34, labelY: 67),
        maxBoxes: 5,
        cropInset: 1.5
    )

    /// mm alrededor de los casilleros en `boxesViewRect`.
    private static let viewMargin = 2.0
    /// mm sobre `labelY`, la línea base del rótulo.
    private static let labelRoom = 4.0

    private func check(_ count: Int) throws {
        guard (1...maxBoxes).contains(count) else { throw LayoutError.boxCountOutOfRange(count) }
    }

    public func boxRects(count: Int) throws -> [CGRect] {
        try check(count)
        return (0..<count).map { CGRect(x: box.x0 + Double($0) * box.pitch, y: box.y, width: box.width, height: box.height) }
    }

    /// Banda con rótulos y casilleros, sin enunciados ni QR: en T1, x 6, y 63, ancho 34·count + 2, alto 30.
    public func boxesViewRect(count: Int) throws -> CGRect {
        try check(count)
        let top = box.labelY - Self.labelRoom
        return CGRect(
            x: box.x0 - Self.viewMargin,
            y: top,
            width: Double(count - 1) * box.pitch + box.width + 2 * Self.viewMargin,
            height: box.y + box.height + Self.viewMargin - top
        )
    }

    /// Esquinas del símbolo en mm, en orden TL, TR, BR, BL.
    public func qrCorners(_ corner: QrPayload.Corner) -> [CGPoint] {
        let origin = corner == .a ? qrA : qrB
        let s = qrSize
        return [
            origin,
            CGPoint(x: origin.x + s, y: origin.y),
            CGPoint(x: origin.x + s, y: origin.y + s),
            CGPoint(x: origin.x, y: origin.y + s),
        ]
    }
}
