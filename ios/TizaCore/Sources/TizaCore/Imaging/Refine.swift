import CoreGraphics
import Foundation

// Port of web/src/imaging/refine.ts.

/// So that the fit does not extrapolate: at least this many vertices, in at least this many boxes.
private let minVertices = 8
private let minBoxes = 3
/// In the second pass a vertex whose residual exceeds max(`rejectFloorMm`, `rejectFactor` × the median residual) is
/// rejected, and the fit is redone once without it: writing against an edge can shift its measurement by up to ~0.6 mm.
/// The first pass rejects nothing: its residuals come mostly from the skewed rectification, not from false measurements.
private let rejectFloorMm = 0.4
private let rejectFactor = 3.0

/// Why the slip was not refined: fewer than `minVertices` vertices, vertices in fewer than `minBoxes` boxes, none in the
/// first two boxes or none in the last two (with 5 boxes: box 1 or 2, and box 4 or 5), or a fit with no solution.
public enum RefineFailure: String, Sendable {
    case tooFewVertices = "too_few_vertices"
    case tooFewBoxes = "too_few_boxes"
    case noFirstBoxes = "no_first_boxes"
    case noLastBoxes = "no_last_boxes"
    case degenerate
}

/// Refined: `slipToImage`, the new homography; `residualMm`, the RMS in slip mm of the vertices used after the final
/// fit; `boxesUsed`, the boxes (from 1) with some vertex used; `vertices`, the vertices used; `rejected`, those rejected
/// in the second pass. Not refined: the reason, the pass that lacked vertices and what that pass had.
public enum Refinement: Equatable, Sendable {
    case refined(slipToImage: [Double], residualMm: Double, boxesUsed: [Int], vertices: Int, rejected: Int)
    case notRefined(reason: RefineFailure, pass: Int, vertices: Int, boxesUsed: [Int])
}

/// A box vertex: its place in `T1` (mm) and where it is in the photo (pixels), with its box from 1.
private struct Vertex {
    var box: Int
    var from: CGPoint
    var to: CGPoint
}

private func invert(_ m: [Double]) -> [Double] {
    let (a, b, c, d, e, f, g, h, i) = (m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8])
    let A = e * i - f * h
    let B = f * g - d * i
    let C = d * h - e * g
    let det = a * A + b * B + c * C
    return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det,
            C / det, (b * g - a * h) / det, (a * e - b * d) / det]
}

/// Distance in slip mm between the vertex's layout place and where `slipToImage` takes its photo point.
private func residualsMm(_ slipToImage: [Double], _ vs: [Vertex]) -> [Double] {
    let back = invert(slipToImage)
    return vs.map { v in
        let p = applyHomography(back, v.to)
        return hypot(Double(p.x - v.from.x), Double(p.y - v.from.y))
    }
}

private func median(_ xs: [Double]) -> Double {
    let s = xs.sorted()
    let m = s.count / 2
    return s.count % 2 == 1 ? s[m] : (s[m - 1] + s[m]) / 2
}

/// The box vertices with both of their edges measured: in slip mm on the slip rectified with `slipToImage`, each moved
/// by the measured offset of its two edges, and taken to the photo with `slipToImage`.
private func measuredVertices(_ edges: BoxEdges, _ slipToImage: [Double], _ boxCount: Int) -> [Vertex] {
    t1BoxRects(boxCount).enumerated().flatMap { k, r -> [Vertex] in
        let e = edges.boxes[k]
        let (x, y, w, h) = (Double(r.origin.x), Double(r.origin.y), Double(r.size.width), Double(r.size.height))
        let corners: [(Double, Double, Double?, Double?)] = [
            (x, y, e.left, e.top),
            (x + w, y, e.right, e.top),
            (x + w, y + h, e.right, e.bottom),
            (x, y + h, e.left, e.bottom),
        ]
        return corners.compactMap { cx, cy, dx, dy in
            guard let dx, let dy else { return nil }
            return Vertex(box: k + 1, from: CGPoint(x: cx, y: cy), to: applyHomography(slipToImage, CGPoint(x: cx + dx, y: cy + dy)))
        }
    }
}

private func boxesOf(_ vs: [Vertex]) -> [Int] {
    Set(vs.map(\.box)).sorted()
}

/// Why these vertices are not enough to refine, or nil if they are.
private func shortfall(_ vs: [Vertex], _ boxCount: Int) -> RefineFailure? {
    let boxes = boxesOf(vs)
    if vs.count < minVertices { return .tooFewVertices }
    if boxes.count < minBoxes { return .tooFewBoxes }
    if !boxes.contains(where: { $0 <= 2 }) { return .noFirstBoxes }
    if !boxes.contains(where: { $0 >= boxCount - 1 }) { return .noLastBoxes }
    return nil
}

/// The same fit as matchSlip (`solveHomography`); nil if it has no solution.
private func fit(_ vs: [Vertex], _ qr: [Correspondence]) -> [Double]? {
    try? solveHomography(vs.map { (from: $0.from, to: $0.to) } + qr.map { (from: $0.from, to: $0.to) })
}

private enum Pass {
    case ok(slipToImage: [Double], used: [Vertex], rejected: Int)
    case failed(reason: RefineFailure, vertices: [Vertex])
}

/// Measures the edges with `slipToImage` and fits the vertices and the QR corners; with `reject`, one rejection round.
private func runPass(_ photo: PixelBuffer, _ slipToImage: [Double], _ boxCount: Int, _ qr: [Correspondence], reject: Bool) -> Pass {
    let vs = measuredVertices(measureBoxEdges(photo, slipToImage, boxCount: boxCount), slipToImage, boxCount)
    if let short = shortfall(vs, boxCount) { return .failed(reason: short, vertices: vs) }
    guard let all = fit(vs, qr) else { return .failed(reason: .degenerate, vertices: vs) }
    if !reject { return .ok(slipToImage: all, used: vs, rejected: 0) }

    let res = residualsMm(all, vs)
    let scaled = rejectFactor * median(res)
    // `Math.max` gives NaN if either is NaN (and then nothing is kept); Swift's `max` would not.
    let limit = scaled.isNaN ? .nan : max(rejectFloorMm, scaled)
    let kept = vs.indices.filter { res[$0] <= limit }.map { vs[$0] }
    if kept.count == vs.count { return .ok(slipToImage: all, used: vs, rejected: 0) }
    if let keptShort = shortfall(kept, boxCount) { return .failed(reason: keptShort, vertices: kept) }
    guard let again = fit(kept, qr) else { return .failed(reason: .degenerate, vertices: kept) }
    return .ok(slipToImage: again, used: kept, rejected: vs.count - kept.count)
}

/// Refines the QR homography (`slipToImage`, slip mm → photo pixels) with the vertices of the printed boxes that
/// `measureBoxEdges` measures.
/// 1. Measures the edges with `slipToImage`. Takes each vertex whose two edges are measured, in slip mm and moved by
///    what was measured, and takes it to the photo with `slipToImage`.
/// 2. Fits, with matchSlip's method, those vertices against their place in `T1` plus the 8 QR corners
///    (`qrCorrespondences`), the only ones that fix the shear across the row.
/// 3. Second pass: measures with the new homography, fits, rejects the vertices with a large residual (`rejectFloorMm`,
///    `rejectFactor`) and fits again without them.
/// Each pass needs `minVertices` vertices in `minBoxes` boxes, with some in the first two boxes and some in the last two;
/// otherwise it returns `.notRefined` with the reason, and the QR homography stands.
public func refineFromBoxEdges(_ photo: PixelBuffer, _ slipToImage: [Double], boxCount: Int, qrCorrespondences: [Correspondence]) -> Refinement {
    let firstFit: [Double]
    switch runPass(photo, slipToImage, boxCount, qrCorrespondences, reject: false) {
    case .failed(let reason, let vs):
        return .notRefined(reason: reason, pass: 1, vertices: vs.count, boxesUsed: boxesOf(vs))
    case .ok(let h, _, _):
        firstFit = h
    }
    switch runPass(photo, firstFit, boxCount, qrCorrespondences, reject: true) {
    case .failed(let reason, let vs):
        return .notRefined(reason: reason, pass: 2, vertices: vs.count, boxesUsed: boxesOf(vs))
    case .ok(let h, let used, let rejected):
        let res = residualsMm(h, used)
        return .refined(
            slipToImage: h,
            residualMm: (res.reduce(0) { $0 + $1 * $1 } / Double(res.count)).squareRoot(),
            boxesUsed: boxesOf(used),
            vertices: used.count,
            rejected: rejected
        )
    }
}
