import CoreGraphics
import Foundation
import TizaCore

// Port of web/test/slipPhoto.ts: synthetic slips with the real printed stroke, for the box-edge and refinement tests.
// It also holds the photo helpers of web/test/helpers.ts that the imaging tests use (`paintSlip`, `solid`, `pixelAt`).

enum Side: CaseIterable, Sendable { case left, right, top, bottom }

/// Identity homography at 10 px per mm: photo pixel (i, j) covers [i, i + 1) x [j, j + 1) tenths of a mm.
let PX = 10.0
let H: [Double] = [PX, 0, 0, 0, PX, 0, 0, 0, 1]
let BACKGROUND: [Double] = [246, 244, 238]
/// The stroke of slipSvg.
let BOX_GRAY: [Double] = [0x8a, 0x98, 0xa8]
/// A dark pen, darker than the printed stroke.
let INK: [Double] = [35, 40, 70]
let STROKE_MM = 0.4

/// `Math.round`: halves go up, towards +infinity.
func jsRound(_ x: Double) -> Double {
    let f = x.rounded(.down)
    return x - f >= 0.5 ? f + 1 : f
}

/// What a `Uint8ClampedArray` stores for `v`: clamped to 0...255, halves to even, NaN as 0.
func clampedByte(_ v: Double) -> UInt8 {
    if v.isNaN || v <= 0 { return 0 }
    if v >= 255 { return 255 }
    return UInt8(v.rounded(.toNearestOrEven))
}

func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> CGRect {
    CGRect(x: x, y: y, width: w, height: h)
}

/// `T1` boxes; the count is always in range in these tests.
func t1Boxes(_ count: Int = 5) -> [CGRect] {
    try! SlipLayout.t1.boxRects(count: count)
}

/// A `widthMm` x `heightMm` buffer at 10 px per mm with a light background.
func blankBuffer(_ widthMm: Double, _ heightMm: Double) -> PixelBuffer {
    let width = Int(jsRound(widthMm * PX))
    let height = Int(jsRound(heightMm * PX))
    var data = [UInt8](repeating: 255, count: width * height * 4)
    let bg = BACKGROUND.map { UInt8($0) }
    data.withUnsafeMutableBufferPointer { d in
        for o in stride(from: 0, to: d.count, by: 4) {
            d[o] = bg[0]
            d[o + 1] = bg[1]
            d[o + 2] = bg[2]
        }
    }
    return PixelBuffer(width: width, height: height, data: data)
}

/// A photo of the whole slip, 210 x 99 mm (or `heightMm`) at 10 px per mm, with a light background.
func blankPhoto(_ heightMm: Double = Double(SlipLayout.t1.slipSize.height)) -> PixelBuffer {
    blankBuffer(Double(SlipLayout.t1.slipSize.width), heightMm)
}

/// Paints a rectangle in mm, with the exact fraction of each pixel it covers (antialiasing).
func fillRect(_ buf: inout PixelBuffer, _ r: CGRect, _ color: [Double]) {
    let x0 = max(0, r.origin.x * PX)
    let x1 = min(Double(buf.width), (r.origin.x + r.size.width) * PX)
    let y0 = max(0, r.origin.y * PX)
    let y1 = min(Double(buf.height), (r.origin.y + r.size.height) * PX)
    let width = buf.width
    buf.data.withUnsafeMutableBufferPointer { d in
        for py in stride(from: Int(y0.rounded(.down)), to: Int(y1.rounded(.up)), by: 1) {
            for px in stride(from: Int(x0.rounded(.down)), to: Int(x1.rounded(.up)), by: 1) {
                let cover = (min(Double(px + 1), x1) - max(Double(px), x0)) * (min(Double(py + 1), y1) - max(Double(py), y0))
                let o = (py * width + px) * 4
                for c in 0..<3 {
                    let v = Double(d[o + c])
                    d[o + c] = clampedByte(v + cover * (color[c] - v))
                }
            }
        }
    }
}

/// The 5 `T1` boxes shifted in x (`dx(x)` mm for each vertical edge at x) and `dy` mm in y: the 0.4 mm grey outline
/// centred on the edge, as slipSvg draws it, and a short grey bar on the label baseline, like the horizontal stroke of a
/// digit. `skip`: boxes not drawn (from 0). `omit(k, side)`: sides not drawn.
func drawBoxes(
    _ buf: inout PixelBuffer,
    dx shift: (Double) -> Double,
    dy: Double = 0,
    skip: [Int] = [],
    omit: (Int, Side) -> Bool = { _, _ in false }
) {
    let s = STROKE_MM / 2
    for (i, b) in t1Boxes().enumerated() where !skip.contains(i) {
        let bx = Double(b.origin.x), bw = Double(b.size.width), bh = Double(b.size.height)
        let left = bx + shift(bx)
        let right = bx + bw + shift(bx + bw)
        let y = Double(b.origin.y) + dy
        if !omit(i, .top) { fillRect(&buf, rect(left - s, y - s, right - left + STROKE_MM, STROKE_MM), BOX_GRAY) }
        if !omit(i, .bottom) { fillRect(&buf, rect(left - s, y + bh - s, right - left + STROKE_MM, STROKE_MM), BOX_GRAY) }
        if !omit(i, .left) { fillRect(&buf, rect(left - s, y - s, STROKE_MM, bh + STROKE_MM), BOX_GRAY) }
        if !omit(i, .right) { fillRect(&buf, rect(right - s, y - s, STROKE_MM, bh + STROKE_MM), BOX_GRAY) }
        fillRect(&buf, rect((left + right) / 2 - 1, SlipLayout.t1.box.labelY + dy - 0.35, 2, 0.35), BOX_GRAY)
    }
}

func drawBoxes(
    _ buf: inout PixelBuffer,
    dx: Double = 0,
    dy: Double = 0,
    skip: [Int] = [],
    omit: (Int, Side) -> Bool = { _, _ in false }
) {
    drawBoxes(&buf, dx: { _ in dx }, dy: dy, skip: skip, omit: omit)
}

func invert(_ m: [Double]) -> [Double] {
    let (a, b, c, d, e, f, g, h, i) = (m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8])
    let A = e * i - f * h
    let B = f * g - d * i
    let C = d * h - e * g
    let det = a * A + b * B + c * C
    return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det,
            C / det, (b * g - a * h) / det, (a * e - b * d) / det]
}

/// Turns `p` `deg` degrees about the centre of the QR whose top-left is `q`.
func rotateAboutQr(_ q: CGPoint, _ deg: Double) -> (CGPoint) -> CGPoint {
    let t = (deg * Double.pi) / 180
    let half = SlipLayout.t1.qrSize / 2
    let cx = Double(q.x) + half
    let cy = Double(q.y) + half
    return { p in
        let x = Double(p.x), y = Double(p.y)
        return CGPoint(x: cx + (x - cx) * cos(t) - (y - cy) * sin(t), y: cy + (x - cx) * sin(t) + (y - cy) * cos(t))
    }
}

/// The homography matchSlip solves with one exact QR and the other (`which`) turned `deg` degrees about its centre.
func tilted(_ truth: [Double], _ which: QrPayload.Corner, _ deg: Double) -> [Double] {
    let layout = SlipLayout.t1
    let rot = rotateAboutQr(which == .a ? layout.qrA : layout.qrB, deg)
    let pairs = [QrPayload.Corner.a, .b].flatMap { k in
        layout.qrCorners(k).map { from in (from: from, to: applyHomography(truth, k == which ? rot(from) : from)) }
    }
    return try! solveHomography(pairs)
}

/// The detections of the two QR codes of slip `TEST0001` no. `seat` photographed with `truth`, with QR A detected
/// turned `degA` degrees about its centre (like the tilted QR of the E6 photos). With them, matchSlip gives
/// `tilted(truth, .a, degA)`.
func tiltedDetections(_ truth: [Double], _ degA: Double, seat: Int = 1) -> [QrDetection] {
    let layout = SlipLayout.t1
    let rot = rotateAboutQr(layout.qrA, degA)
    return [
        QrDetection(text: "T1:TEST0001:\(seat):A", corners: layout.qrCorners(.a).map { applyHomography(truth, rot($0)) }),
        QrDetection(text: "T1:TEST0001:\(seat):B", corners: layout.qrCorners(.b).map { applyHomography(truth, $0) }),
    ]
}

// MARK: - web/test/helpers.ts

/// A synthetic 1400 x 760 px photo, white background, where box i of `T1` (of 5), projected with the homography h, is
/// painted (40i + 40, 0, 0). Each pixel is decided by its centre, taken to mm with the inverse of h.
func paintSlip(_ h: [Double]) -> PixelBuffer {
    let (width, height) = (1400, 760)
    let boxes = t1Boxes().map {
        (x: Double($0.origin.x), y: Double($0.origin.y), w: Double($0.size.width), h: Double($0.size.height))
    }
    let inv = invert(h)
    var data = [UInt8](repeating: 255, count: width * height * 4)
    data.withUnsafeMutableBufferPointer { d in
        for py in 0..<height {
            for px in 0..<width {
                let u = Double(px) + 0.5
                let v = Double(py) + 0.5
                let w = inv[6] * u + inv[7] * v + inv[8]
                let x = (inv[0] * u + inv[1] * v + inv[2]) / w
                let y = (inv[3] * u + inv[4] * v + inv[5]) / w
                guard let i = boxes.firstIndex(where: { x >= $0.x && x <= $0.x + $0.w && y >= $0.y && y <= $0.y + $0.h })
                else { continue }
                let o = (py * width + px) * 4
                d[o] = UInt8(40 * i + 40)
                d[o + 1] = 0
                d[o + 2] = 0
            }
        }
    }
    return PixelBuffer(width: width, height: height, data: data)
}

/// An opaque buffer of a single colour.
func solid(_ w: Int, _ h: Int, _ rgb: [UInt8]) -> PixelBuffer {
    var data = [UInt8](repeating: 255, count: w * h * 4)
    for o in stride(from: 0, to: data.count, by: 4) {
        data[o] = rgb[0]
        data[o + 1] = rgb[1]
        data[o + 2] = rgb[2]
    }
    return PixelBuffer(width: w, height: h, data: data)
}

/// RGBA of pixel (x, y).
func pixelAt(_ buf: PixelBuffer, _ x: Int, _ y: Int) -> [Int] {
    let o = (y * buf.width + x) * 4
    return buf.data[o..<(o + 4)].map(Int.init)
}
