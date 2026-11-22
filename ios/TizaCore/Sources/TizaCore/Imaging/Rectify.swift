import CoreGraphics

// Port of rectifyFromDetections in web/src/imaging/rectifySlip.ts. QR detection is not here: the app detects the codes
// (Vision) and passes the detections.

/// Smallest photo scale over the boxes view, in pixels per mm.
private let minScalePxPerMm = 5.0

/// matchSlip's failures, plus `tooSmall` (the photo has fewer than 5 px per mm over the boxes view) and `outOfFrame` (a
/// corner of the boxes view falls outside the photo: a cut box would come out white).
public enum RectifyFailure: String, Error, Sendable {
    case noQr = "no_qr"
    case badPayload = "bad_payload"
    case oneQr = "one_qr"
    case multipleSlips = "multiple_slips"
    case badGeometry = "bad_geometry"
    case tooSmall = "too_small"
    case outOfFrame = "out_of_frame"

    init(_ failure: MatchFailure) {
        switch failure {
        case .noQr: self = .noQr
        case .badPayload: self = .badPayload
        case .oneQr: self = .oneQr
        case .multipleSlips: self = .multipleSlips
        case .badGeometry: self = .badGeometry
        }
    }
}

/// `boxes`: the crop of each box, `cropInset` mm inwards of its edge per side, at `pxPerMm`; `boxFit` says where it
/// came from (see `cropBoxes`). `boxesView`: the boxes view at `pxPerMm`, in order 1...n. `boxesViewReversed`: the
/// unlabelled montage of `boxes` in order n...1 (`composeMontage`). `residualPx`: matchSlip's. `scalePxPerMm`:
/// `photoScaleAt` of `slipToImage` over the boxes view. `slipToImage`: slip mm → photo pixels, the matrix the crops and
/// the view come from: the refined one if `refinement` is `.refined`, otherwise matchSlip's. `refinement`: what
/// `refineFromBoxEdges` gave; nil with `refine: false`. `cropFlags`: per box, true if its crop goes to review: the slip
/// was not refined, or the crop has a printed border inside on some side (`cropBorderIntrusion`).
public struct RectifiedSlip: Equatable, Sendable {
    public var ticketId: String
    public var seat: Int
    public var boxes: [PixelBuffer]
    public var boxesView: PixelBuffer
    public var boxesViewReversed: PixelBuffer
    public var residualPx: Double
    public var scalePxPerMm: Double
    public var slipToImage: [Double]
    public var refinement: Refinement?
    public var boxFit: [BoxFit]
    public var cropFlags: [Bool]
}

/// Rectifies the slip from QR codes already detected. Traps, like the web's RangeError and before looking at the QR
/// codes, if `boxCount` is not 1 to `maxBoxes`.
///
/// The final matrix is the QR homography refined with the printed box edges (`refineFromBoxEdges`), or the QR one if
/// it could not be refined or with `refine: false`. The crops and the view come from it, and the checks use it, in this
/// order: matchSlip's failure, then `outOfFrame`, then `tooSmall`. When refining (even if it fails), the edges are
/// measured once more with the final matrix and each box is cropped by its edges when it can be (`cropBoxes`). With
/// `refine: false` they are not measured: every crop comes from the QR matrix and all go to review.
public func rectifyFromDetections(
    _ photo: PixelBuffer, detections: [QrDetection], boxCount: Int, refine: Bool = true
) -> Result<RectifiedSlip, RectifyFailure> {
    let layout = SlipLayout.t1
    precondition((1...layout.maxBoxes).contains(boxCount), "boxCount out of 1...\(layout.maxBoxes): \(boxCount)")
    let match: SlipMatch
    switch matchSlip(layout: layout, detections: detections) {
    case .failure(let failure): return .failure(RectifyFailure(failure))
    case .success(let m): match = m
    }
    let qrFit = match.slipToImage
    let refinement = refine ? refineFromBoxEdges(photo, qrFit, boxCount: boxCount, qrCorrespondences: match.correspondences) : nil
    let slipToImage: [Double]
    let refined: Bool
    if case .refined(let h, _, _, _, _)? = refinement {
        slipToImage = h
        refined = true
    } else {
        slipToImage = qrFit
        refined = false
    }

    let view = try! layout.boxesViewRect(count: boxCount)
    let (vx, vy, vw, vh) = (Double(view.origin.x), Double(view.origin.y), Double(view.size.width), Double(view.size.height))
    let viewCorners = [CGPoint(x: vx, y: vy), CGPoint(x: vx + vw, y: vy), CGPoint(x: vx + vw, y: vy + vh), CGPoint(x: vx, y: vy + vh)]
        .map { applyHomography(slipToImage, $0) }
    let (pw, ph) = (Double(photo.width), Double(photo.height))
    let inFrame = viewCorners.allSatisfy { p in
        let (x, y) = (Double(p.x), Double(p.y))
        return x >= 0 && x <= pw && y >= 0 && y <= ph
    }
    if !inFrame { return .failure(.outOfFrame) }

    let scalePxPerMm = photoScaleAt(slipToImage, view)
    if scalePxPerMm < minScalePxPerMm { return .failure(.tooSmall) }

    let boxes: [PixelBuffer]
    let boxFit: [BoxFit]
    if refinement != nil {
        (boxes, boxFit) = cropBoxes(photo, slipToImage, boxCount: boxCount, edges: measureBoxEdges(photo, slipToImage, boxCount: boxCount))
    } else {
        boxes = t1BoxRects(boxCount).map { warpRegion(photo, slipToImage, insetRect($0, layout.cropInset), pxPerMm: pxPerMm) }
        boxFit = Array(repeating: .slip, count: boxCount)
    }
    let cropFlags = boxes.map { refined ? cropBorderIntrusion($0).any : true }
    let boxesView = warpRegion(photo, slipToImage, view, pxPerMm: pxPerMm)
    let boxesViewReversed = composeMontage(boxes, order: Array(boxes.indices.reversed()))
    return .success(RectifiedSlip(
        ticketId: match.ticketId, seat: match.seat, boxes: boxes, boxesView: boxesView, boxesViewReversed: boxesViewReversed,
        residualPx: match.residualPx, scalePxPerMm: scalePxPerMm, slipToImage: slipToImage, refinement: refinement,
        boxFit: boxFit, cropFlags: cropFlags
    ))
}
