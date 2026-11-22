import CoreGraphics
import Foundation

// Port of web/src/imaging/warp.ts.
//
// Pixel coordinates: pixel (i, j) covers [i, i + 1) x [j, j + 1) and its centre is (i + 0.5, j + 0.5), the same corner
// convention the QR detector uses.

/// Pixels per mm of every rectified image: the crops, the boxes view and the region where the box edges are measured.
public let pxPerMm: Double = 10

/// `Math.round` of the web: a half rounds up, towards +infinity (Swift's `.rounded()` takes -2.5 to -3, not -2).
func jsRound(_ x: Double) -> Double {
    let f = x.rounded(.down)
    return x - f >= 0.5 ? f + 1 : f
}

/// What a `Uint8ClampedArray` stores for `v`: clamped to 0...255, a half to even, NaN as 0.
@inline(__always)
func uint8Clamped(_ v: Double) -> UInt8 {
    if !(v > 0) { return 0 } // also NaN
    if v >= 255 { return 255 }
    return UInt8(v.rounded(.toNearestOrEven))
}

/// Rectifies a region of the slip (in mm) into a buffer of `pxPerMm` pixels per mm, sampling bilinearly. What falls
/// outside the photo is opaque white.
public func warpRegion(_ src: PixelBuffer, _ slipToImage: [Double], _ regionMm: CGRect, pxPerMm: Double) -> PixelBuffer {
    precondition(slipToImage.count == 9, "a homography has 9 values")
    let width = Int(jsRound(Double(regionMm.size.width) * pxPerMm))
    let height = Int(jsRound(Double(regionMm.size.height) * pxPerMm))
    precondition(width >= 0 && height >= 0, "the region must not have a negative size")
    let (rx, ry) = (Double(regionMm.origin.x), Double(regionMm.origin.y))
    let (h0, h1, h2, h3, h4, h5, h6, h7, h8) = (
        slipToImage[0], slipToImage[1], slipToImage[2], slipToImage[3], slipToImage[4], slipToImage[5],
        slipToImage[6], slipToImage[7], slipToImage[8]
    )
    var data = [UInt8](repeating: 0, count: width * height * 4)
    src.data.withUnsafeBufferPointer { s in
        data.withUnsafeMutableBufferPointer { out in
            for oy in 0..<height {
                let y = ry + (Double(oy) + 0.5) / pxPerMm
                for ox in 0..<width {
                    let x = rx + (Double(ox) + 0.5) / pxPerMm
                    // applyHomography, with the same order of operations.
                    let w = h6 * x + h7 * y + h8
                    let px = (h0 * x + h1 * y + h2) / w
                    let py = (h3 * x + h4 * y + h5) / w
                    sampleBilinear(s, src.width, src.height, px - 0.5, py - 0.5, out, (oy * width + ox) * 4)
                }
            }
        }
    }
    return PixelBuffer(width: width, height: height, data: data)
}

/// Interpolates between the 4 pixel centres around (fx, fy), in pixel indices. A neighbour outside the photo is
/// opaque white.
@inline(__always)
private func sampleBilinear(
    _ s: UnsafeBufferPointer<UInt8>, _ sw: Int, _ sh: Int, _ fx: Double, _ fy: Double,
    _ out: UnsafeMutableBufferPointer<UInt8>, _ o: Int
) {
    let x0 = fx.rounded(.down)
    let y0 = fy.rounded(.down)
    let ax = fx - x0
    let ay = fy - y0
    // The weights, multiplied in the web's order: `(1 - ax) * (1 - ay) * value`.
    let w00 = (1 - ax) * (1 - ay)
    let w10 = ax * (1 - ay)
    let w01 = (1 - ax) * ay
    let w11 = ax * ay
    guard ax.isFinite, ay.isFinite else {
        // A point at infinity: the web's arithmetic gives NaN, which a Uint8ClampedArray stores as 0.
        for c in 0..<4 { out[o + c] = 0 }
        return
    }
    let (swD, shD) = (Double(sw), Double(sh))
    if x0 >= 0, y0 >= 0, x0 + 1 < swD, y0 + 1 < shD {
        // All four neighbours inside: the common case, unrolled per channel.
        let i00 = (Int(y0) * sw + Int(x0)) * 4
        let i10 = i00 + 4
        let i01 = i00 + sw * 4
        let i11 = i01 + 4
        out[o] = uint8Clamped(w00 * Double(s[i00]) + w10 * Double(s[i10]) + w01 * Double(s[i01]) + w11 * Double(s[i11]))
        out[o + 1] = uint8Clamped(
            w00 * Double(s[i00 + 1]) + w10 * Double(s[i10 + 1]) + w01 * Double(s[i01 + 1]) + w11 * Double(s[i11 + 1]))
        out[o + 2] = uint8Clamped(
            w00 * Double(s[i00 + 2]) + w10 * Double(s[i10 + 2]) + w01 * Double(s[i01 + 2]) + w11 * Double(s[i11 + 2]))
        out[o + 3] = uint8Clamped(
            w00 * Double(s[i00 + 3]) + w10 * Double(s[i10 + 3]) + w01 * Double(s[i01 + 3]) + w11 * Double(s[i11 + 3]))
        return
    }
    /// Index of pixel (x, y) in `s`, or -1 if it falls outside the photo.
    func offset(_ x: Double, _ y: Double) -> Int {
        x >= 0 && y >= 0 && x < swD && y < shD ? (Int(y) * sw + Int(x)) * 4 : -1
    }
    let i00 = offset(x0, y0)
    let i10 = offset(x0 + 1, y0)
    let i01 = offset(x0, y0 + 1)
    let i11 = offset(x0 + 1, y0 + 1)
    func at(_ i: Int, _ c: Int) -> Double { i < 0 ? 255 : Double(s[i + c]) }
    for c in 0..<4 {
        out[o + c] = uint8Clamped(w00 * at(i00, c) + w10 * at(i10, c) + w01 * at(i01, c) + w11 * at(i11, c))
    }
}

/// Photo pixels per slip mm, measured at the centre of `regionMm`: the photo length of 1 mm along x and of 1 mm along
/// y; it returns the smaller one (the most compressed direction rules).
public func photoScaleAt(_ slipToImage: [Double], _ regionMm: CGRect) -> Double {
    let cx = Double(regionMm.origin.x) + Double(regionMm.size.width) / 2
    let cy = Double(regionMm.origin.y) + Double(regionMm.size.height) / 2
    func span(_ a: CGPoint, _ b: CGPoint) -> Double {
        let p = applyHomography(slipToImage, a)
        let q = applyHomography(slipToImage, b)
        return hypot(Double(q.x - p.x), Double(q.y - p.y))
    }
    let alongX = span(CGPoint(x: cx - 0.5, y: cy), CGPoint(x: cx + 0.5, y: cy))
    let alongY = span(CGPoint(x: cx, y: cy - 0.5), CGPoint(x: cx, y: cy + 0.5))
    // `Math.min` gives NaN if either is NaN; Swift's `min` would not.
    return alongX.isNaN || alongY.isNaN ? .nan : min(alongX, alongY)
}
