import Foundation

// Port of cropBorderIntrusion in web/src/imaging/boxEdges.ts, with its constants.

/// Per side of a crop: true if there is a printed border in its inner strip (see `cropBorderIntrusion`).
public struct CropIntrusion: Equatable, Sendable {
    public var left: Bool
    public var right: Bool
    public var top: Bool
    public var bottom: Bool
    public var any: Bool { left || right || top || bottom }

    public init(left: Bool, right: Bool, top: Bool, bottom: Bool) {
        self.left = left
        self.right = right
        self.top = top
        self.bottom = bottom
    }
}

/// Width, in mm, of the inner strip of each side of the crop where a printed border is looked for.
private let intrusionBandMm = 1.5
/// A border is a dark line along at least this fraction of the side: the printed stroke crosses the whole crop.
private let intrusionMinFraction = 0.7
/// A point of the line is dark if it exceeds the paper on each side by this much (darkness 0 to 255).
private let intrusionContrast = 20.0
/// The paper on each side of the line is taken between these distances, in mm: past the half stroke and the blur.
private let intrusionPaperNearMm = 0.6
private let intrusionPaperFarMm = 1.5
/// Gap the line may have without breaking, in mm (noise, uneven ink).
private let intrusionMaxGapMm = 0.5
/// Largest tilt of the line against the side, in degrees (in 1° steps): with a skewed homography the border enters
/// tilted.
private let intrusionMaxTiltDeg = 6

/// Which side of the crop a `CropSide` looks inwards from.
private enum SideKind { case left, right, top, bottom }

/// A side of the crop: the darkness `n` pixels inwards from the side and `t` along it, at `values[n * length + t]`.
private struct CropSide {
    let length: Int
    let depth: Int
    let values: [Float]

    init(_ dark: [Float], width w: Int, height h: Int, _ kind: SideKind) {
        let vertical = kind == .left || kind == .right
        let (length, depth) = vertical ? (h, w) : (w, h)
        var values = [Float](repeating: 0, count: length * depth)
        dark.withUnsafeBufferPointer { d in
            values.withUnsafeMutableBufferPointer { v in
                for n in 0..<depth {
                    for t in 0..<length {
                        let i: Int
                        switch kind {
                        case .left: i = t * w + n
                        case .right: i = t * w + (w - 1 - n)
                        case .top: i = n * w + t
                        case .bottom: i = (h - 1 - n) * w + t
                        }
                        v[n * length + t] = d[i]
                    }
                }
            }
        }
        self.length = length
        self.depth = depth
        self.values = values
    }
}

/// Whether the side has a nearly parallel line (up to `intrusionMaxTiltDeg`) inside its `intrusionBandMm` strip, dark
/// continuously (gaps up to `intrusionMaxGapMm`) along at least `intrusionMinFraction` of the side. Only the points of
/// the line inside the strip count. A point is dark if it exceeds by `intrusionContrast` the paper of both sides (the
/// darker of the minima of each side): a soft shadow raises both at once. Against the side, where there is no paper
/// outwards, it is compared only with the inner one.
private func sideHasBorder(_ side: CropSide) -> Bool {
    let band = min(side.depth, Int(jsRound(intrusionBandMm * pxPerMm)))
    let near = Int(jsRound(intrusionPaperNearMm * pxPerMm))
    let far = Int(jsRound(intrusionPaperFarMm * pxPerMm))
    let (length, depth) = (side.length, side.depth)
    var dark = [Bool](repeating: false, count: band * length)
    side.values.withUnsafeBufferPointer { v in
        /// The smallest value at `t` for n in from...to (clamped to the side), or nil if the range is empty.
        func minAlong(_ t: Int, _ from: Int, _ to: Int) -> Double? {
            let (a, b) = (max(0, from), min(depth - 1, to))
            guard a <= b else { return nil }
            var m = Double(v[a * length + t])
            var n = a + 1
            while n <= b {
                let x = Double(v[n * length + t])
                if x < m { m = x }
                n += 1
            }
            return m
        }
        dark.withUnsafeMutableBufferPointer { out in
            for n in 0..<band {
                for t in 0..<length {
                    let inner = minAlong(t, n + near, n + far)
                    let outer = n - near >= 0 ? minAlong(t, n - far, n - near) : nil
                    let paper = max(inner ?? -.infinity, outer ?? -.infinity)
                    out[n * length + t] = paper.isFinite && Double(v[n * length + t]) - paper >= intrusionContrast
                }
            }
        }
    }
    func isDark(_ n: Double, _ t: Int) -> Bool {
        n >= 0 && n < Double(band) && dark[Int(n) * length + t]
    }
    let need = Int((intrusionMinFraction * Double(length)).rounded(.up))
    let maxGap = Int(jsRound(intrusionMaxGapMm * pxPerMm))
    let mid = Double(length - 1) / 2
    for deg in -intrusionMaxTiltDeg...intrusionMaxTiltDeg {
        let slope = tan((Double(deg) * Double.pi) / 180)
        for n0 in 0..<band {
            var start = -1
            var last = -1
            for t in 0..<length {
                let n = Double(n0) + (Double(t) - mid) * slope
                if !isDark(n.rounded(.down), t) && !isDark(n.rounded(.up), t) { continue }
                if start < 0 || t - last - 1 > maxGap { start = t }
                last = t
                if last - start + 1 >= need { return true }
            }
        }
    }
    return false
}

/// A witness independent of the homography: which sides of a box crop (at `pxPerMm`) have a printed border inside,
/// in their inner `intrusionBandMm`. A border is a line across at least 70 % of the side; writing that touches the side
/// is not. It only looks at the crop's pixels, so it checks the refinement without depending on it.
public func cropBorderIntrusion(_ crop: PixelBuffer) -> CropIntrusion {
    let dark = darkness(crop)
    let (w, h) = (crop.width, crop.height)
    return CropIntrusion(
        left: sideHasBorder(CropSide(dark, width: w, height: h, .left)),
        right: sideHasBorder(CropSide(dark, width: w, height: h, .right)),
        top: sideHasBorder(CropSide(dark, width: w, height: h, .top)),
        bottom: sideHasBorder(CropSide(dark, width: w, height: h, .bottom))
    )
}
