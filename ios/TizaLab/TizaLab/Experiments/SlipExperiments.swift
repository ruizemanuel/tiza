import CoreGraphics
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import TizaCore
import Vision

// E6 y E7. Vision no es un modelo de lenguaje: detecta los QR y hace el OCR en el dispositivo.

enum SlipExperiments {
    /// Resolución de los recortes y de la vista de casilleros.
    static let pxPerMm = 10.0
    /// Por debajo de esta escala en la foto, la captura se rechaza.
    static let minPxPerMm = 5.0

    private static let context = CIContext()

    // MARK: - E6

    /// E6: QR con Vision → `matchSlip` → recortes de los casilleros y vista de casilleros, a 10 px por mm.
    ///
    /// La detección y el recorte usan la misma `CGImage` con orientación `.up`: los dos trabajan en el
    /// mismo espacio de píxeles y la orientación EXIF no se aplica en ninguno.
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

        // 1) La vista de casilleros entra entera en la foto (los bordes cuentan como adentro).
        let width = Double(photo.width)
        let height = Double(photo.height)
        let inFrame = corners(of: view).map { applyHomography(h, $0) }.allSatisfy { $0.x >= 0 && $0.x <= width && $0.y >= 0 && $0.y <= height }
        if !inFrame {
            return finish(ok: false, "out_of_frame; \(String(format: "residualPx=%.3f", match.residualPx)); \(identity)")
        }
        // 2) Escala de la foto en el centro de la vista, igual que `photoScaleAt` en la web: el largo en la
        //    foto de 1 mm a lo largo de x y el de 1 mm a lo largo de y; manda el menor.
        let cx = Double(view.midX)
        let cy = Double(view.midY)
        func span(_ a: CGPoint, _ b: CGPoint) -> Double { distance(applyHomography(h, a), applyHomography(h, b)) }
        let scale = min(
            span(CGPoint(x: cx - 0.5, y: cy), CGPoint(x: cx + 0.5, y: cy)),
            span(CGPoint(x: cx, y: cy - 0.5), CGPoint(x: cx, y: cy + 0.5)))
        // Lo mismo que muestra /lab/slip: residuo en píxeles, escala y residuo en milímetros.
        let scaleText = String(
            format: "residualPx=%.3f; scale=%.3f px/mm; residualMm=%.4f", match.residualPx, scale, match.residualPx / scale)
        if scale < minPxPerMm {
            return finish(ok: false, "too_small; \(scaleText); \(identity)")
        }

        // 3) Recortes: cada casillero achicado `cropInset` mm por lado, y la vista completa.
        let source = CIImage(cgImage: photo)
        let crops = boxes.compactMap { warp(source, rect: $0.insetBy(dx: layout.cropInset, dy: layout.cropInset), h: h) }
        guard crops.count == boxes.count, let viewImage = warp(source, rect: view, h: h) else {
            return finish(ok: false, "render_error; \(scaleText); \(identity)")
        }
        return finish(ok: true, "boxes=\(crops.count); \(scaleText); \(identity)", crops, viewImage)
    }

    /// QR de la foto, con las esquinas en píxeles y el eje Y hacia abajo, en el orden que da Vision
    /// para el símbolo: `topLeft`, `topRight`, `bottomRight`, `bottomLeft`.
    static func detectQrCodes(in photo: CGImage) throws -> [QrDetection] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        try VNImageRequestHandler(cgImage: photo, orientation: .up, options: [:]).perform([request])
        let width = Double(photo.width)
        let height = Double(photo.height)
        return (request.results ?? []).compactMap { observation in
            guard let text = observation.payloadStringValue else { return nil }
            // Vision devuelve puntos normalizados con Y hacia arriba.
            let corners = [observation.topLeft, observation.topRight, observation.bottomRight, observation.bottomLeft]
                .map { CGPoint(x: Double($0.x) * width, y: (1 - Double($0.y)) * height) }
            return QrDetection(text: text, corners: corners)
        }
    }

    /// Dos detecciones con el mismo texto y centros a menos de medio lado son el mismo símbolo: queda la primera.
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

    /// Lleva un rectángulo de la tira, en mm, a una imagen derecha de `pxPerMm` píxeles por mm.
    /// Lo que cae fuera de la foto queda blanco.
    private static func warp(_ source: CIImage, rect: CGRect, h: [Double]) -> CGImage? {
        let imageHeight = source.extent.height
        // Core Image usa el eje Y hacia arriba.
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

    /// E7: OCR de Vision en modo preciso, español e inglés, sobre un recorte. `output` es el texto reconocido.
    /// Los recortes de E6 ya salen derechos (`.up`); una foto elegida trae su orientación EXIF.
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
        // Orden de lectura: de arriba hacia abajo; la caja de Vision tiene Y hacia arriba.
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

    // MARK: - Geometría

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
