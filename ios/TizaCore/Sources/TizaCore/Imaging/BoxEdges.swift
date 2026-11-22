import CoreGraphics
import Foundation

// Port of measureBoxEdges in web/src/imaging/boxEdges.ts, with its constants and its order of operations.

/// Each edge is searched up to this distance from its place in `T1`, in mm. In the E6 photos box 1 reaches ~4.5 mm.
private let edgeSearchMm = 6.0
/// Margin of the rectified region around the boxes: the search plus the background on each side of a stroke.
private let marginMm = 8.0
/// Central fraction of the edge length over which the darkness is averaged: the writing weighs less.
private let centralFraction = 0.6
/// Half width, in mm, of the label column the per-row profile leaves out: a 3.5 mm digit (about 2 mm wide) centred
/// on the box, with room for tilt.
private let labelHalfMm = 2.5
/// A stroke is a local maximum of the profile that stands out at least this much (darkness 0 to 255) over the
/// background of both sides.
private let minProminence = 10.0
/// Distance on each side of the maximum where the background is looked for, in mm: less than the 2 mm between boxes.
private let prominenceSideMm = 1.5
/// Half width of the local-maximum window, in mm (the stroke is 0.4 mm).
private let peakHalfMm = 0.4
/// The centroid of a stroke takes the stretch above half its height, up to this distance from the maximum, in mm.
private let peakReachMm = 1.5
/// Continuity: the averaged span is split into `continuityBands` bands, and a stroke is an edge candidate only if in
/// every band its contrast reaches at least `continuityRatio` of its contrast in the mean, no more than
/// `continuityReachMm` from its place (the edge may be tilted). The contrast is relative to the paper (`contrastAt`).
private let continuityBands = 4
private let continuityRatio = 0.6
private let continuityReachMm = 0.8
/// Tolerance, in mm, on the 2 mm between the right edge of a box and the left edge of the next.
private let pairTolMm = 0.4
/// An anchor agrees with a curve if it is no more than this from it, in mm.
private let anchorTolMm = 0.3
/// A curve is accepted if anchors confirm it at this many positions besides those that define it.
private let minConfirmation = 1
/// An edge takes a stroke only if there is an agreeing anchor no more than this (mm) along the row: one box pitch.
private let reachMm = SlipLayout.t1.box.pitch
/// An edge takes a stroke only if it is the only one no more than this (mm) from the chosen curve.
private let assignTolMm = 0.5

/// Signed offset of each edge, in mm: measured minus `T1`, + to the right and downwards. nil: no stroke.
public struct BoxEdgeOffsets: Equatable, Sendable {
    public var left: Double?
    public var right: Double?
    public var top: Double?
    public var bottom: Double?

    public init(left: Double?, right: Double?, top: Double?, bottom: Double?) {
        self.left = left
        self.right = right
        self.top = top
        self.bottom = bottom
    }
}

/// `maxAbsMm`: the largest |offset| of all edges; nil if some edge had no stroke. `maxMeasuredAbsMm`: the largest over
/// the measured edges; nil if none was measured. `missing`: edges without a stroke.
public struct BoxEdges: Equatable, Sendable {
    public var boxes: [BoxEdgeOffsets]
    public var maxAbsMm: Double?
    public var maxMeasuredAbsMm: Double?
    public var missing: Int

    public init(boxes: [BoxEdgeOffsets], maxAbsMm: Double?, maxMeasuredAbsMm: Double?, missing: Int) {
        self.boxes = boxes
        self.maxAbsMm = maxAbsMm
        self.maxMeasuredAbsMm = maxMeasuredAbsMm
        self.missing = missing
    }
}

/// The `T1` boxes; traps, like the web's RangeError, if `count` is not 1 to `maxBoxes`.
func t1BoxRects(_ count: Int) -> [CGRect] {
    precondition((1...SlipLayout.t1.maxBoxes).contains(count), "boxCount out of 1...\(SlipLayout.t1.maxBoxes): \(count)")
    return try! SlipLayout.t1.boxRects(count: count)
}

/// 255 minus the luminance (Rec. 601) of each pixel, as the web's Float32Array.
func darkness(_ img: PixelBuffer) -> [Float] {
    let n = img.width * img.height
    var out = [Float](repeating: 0, count: n)
    img.data.withUnsafeBufferPointer { d in
        out.withUnsafeMutableBufferPointer { o in
            for i in 0..<n {
                let p = i * 4
                let (r, g, b) = (Double(d[p]), Double(d[p + 1]), Double(d[p + 2]))
                let luminance: Double = 0.299 * r + 0.587 * g + 0.114 * b
                o[i] = Float(255 - luminance)
            }
        }
    }
    return out
}

/// First and last index of the pixels whose centres fall in [fromMm, toMm], on an axis of `size` pixels from originMm.
private func pixelSpan(_ originMm: Double, _ fromMm: Double, _ toMm: Double, _ size: Int) -> (Int, Int) {
    (
        Int(max(0, ((fromMm - originMm) * pxPerMm - 0.5).rounded(.up))),
        Int(min(Double(size - 1), ((toMm - originMm) * pxPerMm - 0.5).rounded(.down)))
    )
}

/// The indices of the spans [i0, i1], in order.
private func indices(_ spans: [(Int, Int)]) -> [Int] {
    spans.flatMap { i0, i1 in i1 >= i0 ? Array(i0...i1) : [] }
}

/// `xs` split into `n` consecutive groups of even sizes.
private func bands(_ xs: [Int], _ n: Int) -> [[Int]] {
    (0..<n).map { b in
        let from = Int(jsRound(Double(b * xs.count) / Double(n)))
        let to = Int(jsRound(Double((b + 1) * xs.count) / Double(n)))
        return to > from ? Array(xs[from..<to]) : []
    }
}

/// Darkness of each column, averaged over the given rows.
private func columnProfile(_ dark: [Float], _ width: Int, _ rows: [Int]) -> [Double] {
    var p = [Double](repeating: 0, count: width)
    dark.withUnsafeBufferPointer { d in
        p.withUnsafeMutableBufferPointer { q in
            for r in rows {
                let base = r * width
                for c in 0..<width { q[c] += Double(d[base + c]) }
            }
        }
    }
    let n = Double(max(1, rows.count))
    return p.map { $0 / n }
}

/// Darkness of each row, averaged over the given columns. Each row adds the columns in their order, as the web does.
private func rowProfile(_ dark: [Float], _ width: Int, _ height: Int, _ cols: [Int]) -> [Double] {
    var p = [Double](repeating: 0, count: height)
    dark.withUnsafeBufferPointer { d in
        p.withUnsafeMutableBufferPointer { q in
            for r in 0..<height {
                let base = r * width
                var sum = 0.0
                for c in cols { sum += Double(d[base + c]) }
                q[r] = sum
            }
        }
    }
    let n = Double(max(1, cols.count))
    return p.map { $0 / n }
}

private func minOf(_ p: [Double], _ from: Int, _ to: Int) -> Double? {
    let (a, b) = (max(0, from), min(p.count - 1, to))
    guard a <= b else { return nil }
    var m = p[a]
    for k in a...b where p[k] < m { m = p[k] }
    return m
}

/// The background under index i: the larger of the minima on each side, within `prominenceSideMm`.
private func baseAt(_ p: [Double], _ i: Int) -> Double {
    let side = Int(jsRound(prominenceSideMm * pxPerMm))
    let left = minOf(p, i - side, i - 1)
    let right = minOf(p, i + 1, i + side)
    return max(left ?? right ?? p[i], right ?? left ?? p[i])
}

/// Centre of the stroke, as a fractional index: the centroid of the profile over `base` on the stretch around the
/// maximum `i` that stays above half its height.
private func centroid(_ p: [Double], _ i: Int, _ base: Double) -> Double {
    let half = (p[i] - base) / 2
    let reach = Int(jsRound(peakReachMm * pxPerMm))
    var a = i
    var b = i
    while a > 0 && i - a < reach && p[a - 1] - base >= half { a -= 1 }
    while b < p.count - 1 && b - i < reach && p[b + 1] - base >= half { b += 1 }
    var sw = 0.0
    var s = 0.0
    for k in a...b {
        sw += p[k] - base
        s += (p[k] - base) * Double(k)
    }
    return s / sw
}

/// Contrast of the profile at index i, relative to the paper: what it stands out over its background, divided by what
/// the background has left to black, with darkness from 0 to 255.
private func contrastAt(_ p: [Double], _ i: Int, _ base: Double) -> Double {
    (p[i] - base) / max(1, 255 - base)
}

/// Positions (mm) of the profile's strokes, in increasing order: local maxima (the first of a plateau) that stand out
/// `minProminence` over the minimum of each side and continue in every band of `bandProfiles`.
private func findPeaks(_ p: [Double], _ bandProfiles: [[Double]], _ toMm: (Double) -> Double) -> [Double] {
    let half = Int(jsRound(peakHalfMm * pxPerMm))
    let reach = Int(jsRound(continuityReachMm * pxPerMm))
    var peaks: [Double] = []
    for i in 0..<p.count {
        var isMax = true
        var k = max(0, i - half)
        let end = min(p.count - 1, i + half)
        while k <= end && isMax {
            if k < i ? p[k] >= p[i] : p[k] > p[i] { isMax = false }
            k += 1
        }
        if !isMax { continue }
        let base = baseAt(p, i)
        if p[i] - base < minProminence { continue }
        let contrast = contrastAt(p, i, base)
        let continuous = bandProfiles.allSatisfy { band in
            var best = -Double.infinity
            var k = max(0, i - reach)
            let end = min(band.count - 1, i + reach)
            while k <= end {
                best = max(best, contrastAt(band, k, baseAt(band, k)))
                k += 1
            }
            return best >= continuityRatio * contrast
        }
        if continuous { peaks.append(toMm(centroid(p, i, base))) }
    }
    return peaks.sorted()
}

/// An edge: `u`, its position along the row (mm); `offsets`, the strokes no more than `edgeSearchMm` away, minus its
/// place in the layout.
private struct EdgeItem {
    var u: Double
    var offsets: [Double]
}

private func edgeItem(_ u: Double, _ expected: Double, _ peaks: [Double]) -> EdgeItem {
    EdgeItem(u: u, offsets: peaks.map { $0 - expected }.filter { abs($0) <= edgeSearchMm })
}

/// An anchor of the curve: an offset `d` at `u`.
private struct Anchor: Equatable {
    var u: Double
    var d: Double
}

/// The polynomial of degree anchors.count - 1 through the anchors (Lagrange), evaluated at u.
private func interpolate(_ anchors: [Anchor], _ u: Double) -> Double {
    var sum = 0.0
    for (i, a) in anchors.enumerated() {
        var term = a.d
        for (j, b) in anchors.enumerated() where j != i { term *= (u - b.u) / (a.u - b.u) }
        sum += term
    }
    return sum
}

/// The curves to try, in the web's order: through one, two or three anchors with distinct `u`.
private func forEachCurve(_ anchors: [Anchor], _ body: ([Anchor]) -> Void) {
    let n = anchors.count
    for i in 0..<n {
        let p = anchors[i]
        body([p])
        for j in (i + 1)..<n {
            let q = anchors[j]
            if q.u == p.u { continue }
            body([p, q])
            for k in (j + 1)..<n {
                let r = anchors[k]
                if r.u != p.u && r.u != q.u { body([p, q, r]) }
            }
        }
    }
}

/// The anchors that agree with the curve: at each `u`, the closest one no more than `anchorTolMm` away.
private func agreeing(_ curve: [Anchor], _ anchors: [Anchor]) -> [Anchor] {
    // A list keyed by `u`, in insertion order, like the web's Map.
    var best: [(a: Anchor, dist: Double)] = []
    for a in anchors {
        let dist = abs(a.d - interpolate(curve, a.u))
        if dist > anchorTolMm { continue }
        if let i = best.firstIndex(where: { $0.a.u == a.u }) {
            if dist < best[i].dist { best[i] = (a, dist) }
        } else {
            best.append((a, dist))
        }
    }
    return best.map(\.a).sorted { $0.u < $1.u }
}

/// The curve through the anchors: constant, line, or least-squares parabola (with 3 or more).
private func refit(_ anchors: [Anchor]) -> (Double) -> Double {
    if anchors.count <= 2 { return { u in interpolate(anchors, u) } }
    let mean = anchors.reduce(0) { $0 + $1.u } / Double(anchors.count)
    // Normal equations of d = c0 + c1·t + c2·t², with t = u - mean.
    var m: [[Double]] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    var v: [Double] = [0, 0, 0]
    for a in anchors {
        let t = a.u - mean
        let row = [1, t, t * t]
        for i in 0..<3 {
            v[i] += row[i] * a.d
            for j in 0..<3 { m[i][j] += row[i] * row[j] }
        }
    }
    func det(_ x: [[Double]]) -> Double {
        x[0][0] * (x[1][1] * x[2][2] - x[1][2] * x[2][1]) - x[0][1] * (x[1][0] * x[2][2] - x[1][2] * x[2][0])
            + x[0][2] * (x[1][0] * x[2][1] - x[1][1] * x[2][0])
    }
    let d = det(m)
    let c = (0..<3).map { k in det(m.enumerated().map { i, r in r.enumerated().map { j, val in j == k ? v[i] : val } }) / d }
    return { u in c[0] + c[1] * (u - mean) + c[2] * ((u - mean) * (u - mean)) }
}

/// Chooses at most one stroke for each edge (see `fitEdges` in boxEdges.ts for the reasoning): constants, lines and
/// parabolas through one, two or three `anchors` are tried and chosen by agreement; the final curve is refitted on all
/// agreeing anchors; an assignment that another equally good curve does not share is ambiguous (nil); an edge takes a
/// stroke if it is the only one within `assignTolMm` of the curve and an agreeing anchor is within `reachMm`. If the
/// best curve lacks `minConfirmation` confirming positions, everything is nil. `forcedNull`: edges already known to be
/// ambiguous. It returns the measured offset (not the curve's) of each edge.
private func fitEdges(_ items: [EdgeItem], _ anchors: [Anchor], _ forcedNull: Set<Int> = []) -> [Double?] {
    var bestScore: (Int, Int)?
    var tied: [[Anchor]] = []
    forEachCurve(anchors) { curve in
        let inliers = agreeing(curve, anchors)
        let score = (inliers.count, inliers.count - curve.count)
        let cmp: Int
        if let best = bestScore { cmp = score.0 != best.0 ? score.0 - best.0 : score.1 - best.1 } else { cmp = 1 }
        if cmp < 0 { return }
        if cmp > 0 {
            bestScore = score
            tied.removeAll()
        }
        if let i = tied.firstIndex(of: inliers) { tied[i] = inliers } else { tied.append(inliers) }
    }
    guard let best = bestScore, best.1 >= minConfirmation else { return items.map { _ in nil } }
    let assignments = tied.map { inliers -> [Double?] in
        let curve = refit(inliers)
        return items.map { it -> Double? in
            if !inliers.contains(where: { abs($0.u - it.u) <= reachMm }) { return nil }
            let near = it.offsets.filter { abs($0 - curve(it.u)) <= assignTolMm }
            return near.count == 1 ? near[0] : nil
        }
    }
    return items.indices.map { i in
        if forcedNull.contains(i) { return nil }
        let v = assignments[0][i]
        return assignments.allSatisfy { $0[i] == v } ? v : nil
    }
}

/// Anchors of the vertical edges, in order along the row: L1, R1, L2, R2, … Only the pairs of strokes of a gap 2 mm
/// apart (± `pairTolMm`) with no other stroke between them anchor, as on the printed slip: the left one is Rk and the
/// right one Lk+1. If a pair shares a stroke with another pair of the same gap, that gap is ambiguous: it does not
/// anchor and its two edges go in `ambiguous` (they stay nil).
private func verticalAnchors(_ items: [EdgeItem], _ peaks: [Double]) -> (anchors: [Anchor], ambiguous: Set<Int>) {
    let gap = SlipLayout.t1.box.pitch - SlipLayout.t1.box.width
    var anchors: [Anchor] = []
    var ambiguous = Set<Int>()
    var k = 1
    while k + 1 < items.count {
        defer { k += 2 }
        let right = items[k]
        let left = items[k + 1]
        var pairs: [(p: Double, q: Double)] = []
        for dr in right.offsets {
            for dl in left.offsets {
                let p = right.u + dr
                let q = left.u + dl
                if abs(q - p - gap) <= pairTolMm && !peaks.contains(where: { $0 > p && $0 < q }) { pairs.append((p, q)) }
            }
        }
        let shared = pairs.indices.contains { i in
            pairs.indices.contains { j in
                let (a, b) = (pairs[i], pairs[j])
                return j > i && (a.p == b.p || a.q == b.q || a.p == b.q || a.q == b.p)
            }
        }
        if shared {
            ambiguous.insert(k)
            ambiguous.insert(k + 1)
            continue
        }
        for (p, q) in pairs { anchors.append(Anchor(u: (right.u + left.u) / 2, d: (p - right.u + (q - left.u)) / 2)) }
    }
    return (anchors, ambiguous)
}

/// Where the printed box edges fall on the slip rectified with `slipToImage`. It rectifies the boxes' region with
/// `marginMm` of margin at `pxPerMm` and looks for each edge up to `edgeSearchMm` from its place in `T1`; the candidates
/// are the strokes that cross the whole averaged span. Left and right edges: per-column darkness profile over the
/// central 60 % of the boxes' height, the 2·boxCount edges solved together and anchored by the gaps. Top and bottom
/// edges: per-row profile over the central 60 % of each box's width, without the label column, both shifted with the
/// box by its measured vertical edges; the tops on one curve and the bottoms on another.
public func measureBoxEdges(_ photo: PixelBuffer, _ slipToImage: [Double], boxCount: Int) -> BoxEdges {
    let boxes = t1BoxRects(boxCount)
    let rects = boxes.map { (x: Double($0.origin.x), y: Double($0.origin.y), w: Double($0.size.width), h: Double($0.size.height)) }
    let first = rects[0]
    let last = rects[rects.count - 1]
    let region = (x: first.x - marginMm, y: first.y - marginMm, w: last.x + last.w - first.x + 2 * marginMm, h: first.h + 2 * marginMm)
    let img = warpRegion(photo, slipToImage, CGRect(x: region.x, y: region.y, width: region.w, height: region.h), pxPerMm: pxPerMm)
    let dark = darkness(img)
    let colMm = { (i: Double) in region.x + (i + 0.5) / pxPerMm }
    let rowMm = { (i: Double) in region.y + (i + 0.5) / pxPerMm }
    let trim = (1 - centralFraction) / 2

    let rows = indices([pixelSpan(region.y, first.y + trim * first.h, first.y + (1 - trim) * first.h, img.height)])
    let xBands = bands(rows, continuityBands).map { columnProfile(dark, img.width, $0) }
    let xPeaks = findPeaks(columnProfile(dark, img.width, rows), xBands, colMm)
    let xItems = rects.flatMap { b in [edgeItem(b.x, b.x, xPeaks), edgeItem(b.x + b.w, b.x + b.w, xPeaks)] }
    let (anchors, ambiguous) = verticalAnchors(xItems, xPeaks)
    let x = fitEdges(xItems, anchors, ambiguous)

    let yPeaks = rects.enumerated().map { k, b -> [Double] in
        // The span and the label column move with the box, by its measured left and right edges. With neither
        // measured, the span stays at its layout place and the whole strip where the label could be is left out.
        let measured = [x[2 * k], x[2 * k + 1]].compactMap { $0 }
        let shift = measured.isEmpty ? 0 : measured.reduce(0, +) / Double(measured.count)
        let halfWidth = measured.isEmpty ? labelHalfMm + edgeSearchMm : labelHalfMm
        let left = b.x + shift
        let center = left + b.w / 2
        let cols = indices([
            pixelSpan(region.x, left + trim * b.w, center - halfWidth, img.width),
            pixelSpan(region.x, center + halfWidth, left + (1 - trim) * b.w, img.width),
        ])
        let yBands = bands(cols, continuityBands).map { rowProfile(dark, img.width, img.height, $0) }
        return findPeaks(rowProfile(dark, img.width, img.height, cols), yBands, rowMm)
    }
    func horizontal(_ edgeY: (Double, Double) -> Double) -> [Double?] {
        let items = rects.enumerated().map { k, b in edgeItem(b.x + b.w / 2, edgeY(b.y, b.h), yPeaks[k]) }
        return fitEdges(items, items.flatMap { it in it.offsets.map { Anchor(u: it.u, d: $0) } })
    }
    let top = horizontal { y, _ in y }
    let bottom = horizontal { y, h in y + h }

    let out = rects.indices.map { k in BoxEdgeOffsets(left: x[2 * k], right: x[2 * k + 1], top: top[k], bottom: bottom[k]) }
    let all = out.flatMap { [$0.left, $0.right, $0.top, $0.bottom] }
    let measured = all.compactMap { $0 }.map { abs($0) }
    let missing = all.count - measured.count
    let maxMeasuredAbsMm = measured.max()
    return BoxEdges(boxes: out, maxAbsMm: missing > 0 ? nil : maxMeasuredAbsMm, maxMeasuredAbsMm: maxMeasuredAbsMm, missing: missing)
}
