import CoreGraphics

// Port de shared/src/layout/homography.ts, con el mismo método y el mismo orden de operaciones,
// para que un caso con ruido dé la misma estimación que en TypeScript.

public enum HomographyError: Error, Equatable, Sendable {
    /// Hacen falta al menos 4 pares de puntos.
    case tooFewPairs(Int)
    /// Puntos degenerados: el sistema no tiene solución finita.
    case noSolution
}

/// Gauss con pivoteo parcial y sustitución hacia atrás.
private func gauss(_ matrix: [[Double]], _ rhs: [Double]) -> [Double] {
    var a = matrix
    var b = rhs
    let n = b.count
    for c in 0..<n {
        var p = c
        for r in (c + 1)..<n where abs(a[r][c]) > abs(a[p][c]) { p = r }
        a.swapAt(c, p)
        b.swapAt(c, p)
        for r in (c + 1)..<n {
            let f = a[r][c] / a[c][c]
            for k in c..<n { a[r][k] -= f * a[c][k] }
            b[r] -= f * b[c]
        }
    }
    var x = [Double](repeating: 0, count: n)
    for r in stride(from: n - 1, through: 0, by: -1) {
        var s = b[r]
        for k in (r + 1)..<n { s -= a[r][k] * x[k] }
        x[r] = s / a[r][r]
    }
    return x
}

/// Homografía `from` → `to` como 9 valores por filas, con el último en 1.
///
/// Mínimos cuadrados con h[8] = 1: dos filas por par y ecuaciones normales (AᵀA h = Aᵀb), resueltas
/// con Gauss. Coordenadas crudas, sin normalizar.
public func solveHomography(_ pairs: [(from: CGPoint, to: CGPoint)]) throws -> [Double] {
    guard pairs.count >= 4 else { throw HomographyError.tooFewPairs(pairs.count) }
    var ata = [[Double]](repeating: [Double](repeating: 0, count: 8), count: 8)
    var atb = [Double](repeating: 0, count: 8)
    for pair in pairs {
        let x = Double(pair.from.x), y = Double(pair.from.y)
        let u = Double(pair.to.x), v = Double(pair.to.y)
        let rows: [(row: [Double], rhs: Double)] = [
            ([x, y, 1, 0, 0, 0, -u * x, -u * y], u),
            ([0, 0, 0, x, y, 1, -v * x, -v * y], v),
        ]
        for (row, rhs) in rows {
            for i in 0..<8 {
                atb[i] += row[i] * rhs
                for j in 0..<8 { ata[i][j] += row[i] * row[j] }
            }
        }
    }
    let h = gauss(ata, atb)
    guard h.allSatisfy(\.isFinite) else { throw HomographyError.noSolution }
    return h + [1]
}

/// `h` son los 9 valores de `solveHomography`.
public func applyHomography(_ h: [Double], _ p: CGPoint) -> CGPoint {
    precondition(h.count == 9, "una homografía tiene 9 valores")
    let x = Double(p.x), y = Double(p.y)
    let w = h[6] * x + h[7] * y + h[8]
    return CGPoint(x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w)
}
