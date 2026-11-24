import CoreGraphics
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import TizaCore
import Vision

// E6 and E7. Vision is not a language model: it detects the QR codes and does the OCR on the device.

enum SlipExperiments {
    /// Resolution of the crops and of the boxes view.
    static let pxPerMm = 10.0
    /// Below this scale in the photo, the capture is rejected.
    static let minPxPerMm = 5.0

    private static let context = CIContext()

    // MARK: - E6

    /// E6: QR codes with Vision → `matchSlip` → box crops and boxes view, at 10 px per mm.
    ///
    /// Detection and cropping use the same `CGImage` with `.up` orientation: both work in the
    /// same pixel space and the EXIF orientation is applied to neither.
    static func rectify(photo: CGImage, boxCount: Int) async -> (result: ExperimentResult, boxes: [CGImage], boxesView: CGImage?) {
        let clock = ContinuousClock()
        let start = clock.now
        func finish(ok: Bool, _ detail: String, _ boxes: [CGImage] = [], _ view: CGImage? = nil) -> (result: ExperimentResult, boxes: [CGImage], boxesView: CGImage?) {
            let d = clock.now - start
            let ms = (Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15).rounded()
            return (ExperimentResult(id: "E6", ok: ok, ms: ms, detail: detail, output: nil), boxes, view)
        }

        let layout = SlipLayout.t1
        let size = "photo=\(photo.width)x\(photo.height)"
        let detections: [QrDetection]
        do {
            detections = dedupe(try detectQrCodes(in: photo))
        } catch {
            return finish(ok: false, "vision_error: \(error); \(size)")
        }

        let match: SlipMatch
        switch matchSlip(layout: layout, detections: detections) {
        case .failure(let reason):
            return finish(ok: false, "\(reason.rawValue); detections=\(detections.count) [\(detections.map(\.text).joined(separator: ", "))]; \(size)")
        case .success(let m):
            match = m
        }

        let h = match.slipToImage
        let view: CGRect
        let boxes: [CGRect]
        do {
            view = try layout.boxesViewRect(count: boxCount)
            boxes = try layout.boxRects(count: boxCount)
        } catch {
            return finish(ok: false, "bad_box_count: \(boxCount)")
        }

        let identity = "ticket=\(match.ticketId); seat=\(match.seat); \(size)"

        // 1) The boxes view fits entirely in the photo (borders count as inside).
        let width = Double(photo.width)
        let height = Double(photo.height)
        let inFrame = corners(of: view).map { applyHomography(h, $0) }.allSatisfy { $0.x >= 0 && $0.x <= width && $0.y >= 0 && $0.y <= height }
        if !inFrame {
            return finish(ok: false, "out_of_frame; \(String(format: "residualPx=%.3f", match.residualPx)); \(identity)")
        }
        // 2) Photo scale at the center of the view, same as `photoScaleAt` on the web: the length in the
        //    photo of 1 mm along x and of 1 mm along y; the smaller one wins.
        let cx = Double(view.midX)
        let cy = Double(view.midY)
        func span(_ a: CGPoint, _ b: CGPoint) -> Double { distance(applyHomography(h, a), applyHomography(h, b)) }
        let scale = min(
            span(CGPoint(x: cx - 0.5, y: cy), CGPoint(x: cx + 0.5, y: cy)),
            span(CGPoint(x: cx, y: cy - 0.5), CGPoint(x: cx, y: cy + 0.5)))
        // The same as /lab/slip shows: residual in pixels, scale and residual in millimeters.
        let scaleText = String(
            format: "residualPx=%.3f; scale=%.3f px/mm; residualMm=%.4f", match.residualPx, scale, match.residualPx / scale)
        if scale < minPxPerMm {
            return finish(ok: false, "too_small; \(scaleText); \(identity)")
        }

        // 3) Crops: each box shrunk `cropInset` mm per side, and the full view.
        let source = CIImage(cgImage: photo)
        let crops = boxes.compactMap { warp(source, rect: $0.insetBy(dx: layout.cropInset, dy: layout.cropInset), h: h) }
        guard crops.count == boxes.count, let viewImage = warp(source, rect: view, h: h) else {
            return finish(ok: false, "render_error; \(scaleText); \(identity)")
        }
        return finish(ok: true, "boxes=\(crops.count); \(scaleText); \(identity)", crops, viewImage)
    }

    /// QR codes in the photo, with corners in pixels and the Y axis pointing down, in the order Vision gives
    /// for the symbol: `topLeft`, `topRight`, `bottomRight`, `bottomLeft`.
    static func detectQrCodes(in photo: CGImage) throws -> [QrDetection] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        try VNImageRequestHandler(cgImage: photo, orientation: .up, options: [:]).perform([request])
        let width = Double(photo.width)
        let height = Double(photo.height)
        return (request.results ?? []).compactMap { observation in
            guard let text = observation.payloadStringValue else { return nil }
            // Vision returns normalized points with Y pointing up.
            let corners = [observation.topLeft, observation.topRight, observation.bottomRight, observation.bottomLeft]
                .map { CGPoint(x: Double($0.x) * width, y: (1 - Double($0.y)) * height) }
            return QrDetection(text: text, corners: corners)
        }
    }

    /// Two detections with the same text and centers less than half a side apart are the same symbol: the first stays.
    static func dedupe(_ detections: [QrDetection]) -> [QrDetection] {
        var kept: [QrDetection] = []
        for d in detections {
            let duplicate = kept.contains { k in
                k.text == d.text && k.corners.count == 4 && d.corners.count == 4
                    && distance(centroid(k.corners), centroid(d.corners)) < 0.5 * perimeter(k.corners) / 4
            }
            if !duplicate { kept.append(d) }
        }
        return kept
    }

    /// Takes a slip rectangle, in mm, to an upright image of `pxPerMm` pixels per mm.
    /// What falls outside the photo stays white.
    private static func warp(_ source: CIImage, rect: CGRect, h: [Double]) -> CGImage? {
        let imageHeight = source.extent.height
        // Core Image uses the Y axis pointing up.
        let quad = corners(of: rect).map { p -> CGPoint in
            let q = applyHomography(h, p)
            return CGPoint(x: q.x, y: imageHeight - q.y)
        }
        let filter = CIFilter.perspectiveCorrection()
        filter.inputImage = source
        filter.topLeft = quad[0]
        filter.topRight = quad[1]
        filter.bottomRight = quad[2]
        filter.bottomLeft = quad[3]
        guard let corrected = filter.outputImage, corrected.extent.width > 0, corrected.extent.height > 0 else { return nil }

        let target = CGRect(x: 0, y: 0, width: (rect.width * pxPerMm).rounded(), height: (rect.height * pxPerMm).rounded())
        let scaled =
            corrected
            .transformed(by: CGAffineTransform(translationX: -corrected.extent.minX, y: -corrected.extent.minY))
            .transformed(by: CGAffineTransform(scaleX: target.width / corrected.extent.width, y: target.height / corrected.extent.height))
        let white = CIImage(color: .white).cropped(to: target)
        return context.createCGImage(scaled.composited(over: white), from: target)
    }

    // MARK: - E7

    /// E7: Vision OCR in accurate mode, Spanish and English, on a crop. `output` is the recognized text.
    /// The E6 crops already come out upright (`.up`); a chosen photo carries its EXIF orientation.
    static func visionRead(_ box: CGImage, orientation: CGImagePropertyOrientation = .up) async -> ExperimentResult {
        let clock = ContinuousClock()
        let start = clock.now
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["es-ES", "en-US"]
        request.usesLanguageCorrection = false
        do {
            try VNImageRequestHandler(cgImage: box, orientation: orientation, options: [:]).perform([request])
        } catch {
            return ExperimentResult(id: "E7", ok: false, ms: nil, detail: "vision_error: \(error)", output: nil)
        }
        let d = clock.now - start
        let ms = (Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15).rounded()
        // Reading order: top to bottom; Vision's box has Y pointing up.
        let lines = (request.results ?? [])
            .sorted { $0.boundingBox.midY > $1.boundingBox.midY }
            .compactMap { $0.topCandidates(1).first }
        let text = lines.map(\.string).joined(separator: " ")
        let confidence = lines.map { String(format: "%.2f", $0.confidence) }.joined(separator: ",")
        return ExperimentResult(
            id: "E7", ok: true, ms: ms,
            detail: "VNRecognizeTextRequest accurate es-ES+en-US, no language correction; observations=\(lines.count); confidence=[\(confidence)]; image=\(box.width)x\(box.height); exifOrientation=\(orientation.rawValue)",
            output: text)
    }

    // MARK: - Geometry

    /// TL, TR, BR, BL.
    private static func corners(of r: CGRect) -> [CGPoint] {
        [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY), CGPoint(x: r.maxX, y: r.maxY), CGPoint(x: r.minX, y: r.maxY)]
    }

    private static func distance(_ a: CGPoint, _ b: CGPoint) -> Double {
        hypot(Double(a.x - b.x), Double(a.y - b.y))
    }

    private static func centroid(_ c: [CGPoint]) -> CGPoint {
        CGPoint(x: c.map(\.x).reduce(0, +) / Double(c.count), y: c.map(\.y).reduce(0, +) / Double(c.count))
    }

    private static func perimeter(_ c: [CGPoint]) -> Double {
        guard c.count == 4 else { return 0 }
        return (0..<4).map { distance(c[$0], c[($0 + 1) % 4]) }.reduce(0, +)
    }
}
