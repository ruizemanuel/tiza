import CoreGraphics
import Foundation

// Port of web/src/imaging/boxFit.ts.

/// How much, in mm, the measured width or height of a box may differ from `T1`'s for the box to be cropped by its
/// edges: the printed boxes measure what the layout says, so a larger difference is a badly measured edge.
public let boxSizeTolMm = 0.6

/// Where a box crop came from: `box`, its four measured edges (`perBoxCropRect`); `slip`, the slip fit, the layout box
/// shrunk by `cropInset` with the slip's matrix.
public enum BoxFit: String, Sendable, Codable {
    case box
    case slip
}

/// A value in mm rounded to 0.1 mm: one pixel at `pxPerMm`.
private func snap(_ mm: Double) -> Double {
    jsRound(mm * pxPerMm) / pxPerMm
}

/// The crop of `box` (slip mm, from `T1`) by its measured edges (`offsets`, on the slip rectified with the matrix the
/// crop will use): the measured box, `x + left`, `w + right − left`, `y + top`, `h + bottom − top`, shrunk `insetMm` per
/// side, each value rounded to 0.1 mm. nil if an edge was not measured or if the measured width or height differs from
/// the layout's by more than `boxSizeTolMm`.
public func perBoxCropRect(_ box: CGRect, _ offsets: BoxEdgeOffsets, insetMm: Double) -> CGRect? {
    guard let left = offsets.left, let right = offsets.right, let top = offsets.top, let bottom = offsets.bottom else { return nil }
    // |w' − w| and |h' − h| without going through w' and h': 32 + 0.6 − 32 is not exactly 0.6.
    if abs(right - left) > boxSizeTolMm || abs(bottom - top) > boxSizeTolMm { return nil }
    let (x, y, w, h) = (Double(box.origin.x), Double(box.origin.y), Double(box.size.width), Double(box.size.height))
    let measured = (x: x + left, y: y + top, w: w + right - left, h: h + bottom - top)
    return CGRect(
        x: snap(measured.x + insetMm), y: snap(measured.y + insetMm),
        width: snap(measured.w - 2 * insetMm), height: snap(measured.h - 2 * insetMm)
    )
}

/// The layout box shrunk `mm` per side.
func insetRect(_ r: CGRect, _ mm: Double) -> CGRect {
    CGRect(
        x: Double(r.origin.x) + mm, y: Double(r.origin.y) + mm,
        width: Double(r.size.width) - 2 * mm, height: Double(r.size.height) - 2 * mm
    )
}

/// The crops of the `boxCount` boxes, at `pxPerMm`, with the matrix `slipToImage`: each by its edges measured with that
/// matrix (`edges`, from `measureBoxEdges`) if `perBoxCropRect` allows it (`box`), and otherwise the layout box shrunk
/// `cropInset` (`slip`). Traps, like the web's RangeError, if `edges` does not hold one box for each.
public func cropBoxes(_ photo: PixelBuffer, _ slipToImage: [Double], boxCount: Int, edges: BoxEdges) -> (boxes: [PixelBuffer], boxFit: [BoxFit]) {
    let rects = t1BoxRects(boxCount)
    precondition(edges.boxes.count == boxCount, "cropBoxes: \(edges.boxes.count) measured boxes for \(boxCount)")
    let inset = SlipLayout.t1.cropInset
    var boxes: [PixelBuffer] = []
    var boxFit: [BoxFit] = []
    for (k, b) in rects.enumerated() {
        let own = perBoxCropRect(b, edges.boxes[k], insetMm: inset)
        boxes.append(warpRegion(photo, slipToImage, own ?? insetRect(b, inset), pxPerMm: pxPerMm))
        boxFit.append(own == nil ? .slip : .box)
    }
    return (boxes, boxFit)
}
