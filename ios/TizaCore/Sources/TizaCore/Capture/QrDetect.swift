import CoreGraphics
import Vision

// QR detection with Vision, the iOS counterpart of web/src/imaging/detectQr.ts (zxing there). Vision is used only for
// this: `VNDetectBarcodesRequest` with the `.qr` symbology.

/// The QR codes of `image`, each symbol once (`dedupeDetections`). Vision reads the image as stored (orientation `.up`,
/// the EXIF orientation is not applied), the same pixel space as `PixelBuffer(cgImage:)`. The corners are those of the
/// symbol in its own order TL, TR, BR, BL (of the QR, not of the image), in image pixels with the Y axis down. A symbol
/// whose payload is not a string is left out. Throws what Vision throws.
public func detectQrCodes(in image: CGImage) throws -> [QrDetection] {
    let request = qrRequest()
    try VNImageRequestHandler(cgImage: image, orientation: .up, options: [:]).perform([request])
    let width = Double(image.width)
    let height = Double(image.height)
    let detections = (request.results ?? []).compactMap { observation -> QrDetection? in
        guard let text = observation.payloadStringValue else { return nil }
        // Vision gives normalized points with the Y axis up.
        let corners = [observation.topLeft, observation.topRight, observation.bottomRight, observation.bottomLeft]
            .map { CGPoint(x: Double($0.x) * width, y: (1 - Double($0.y)) * height) }
        return QrDetection(text: text, corners: corners)
    }
    return dedupeDetections(detections)
}

/// The barcode request for QR codes. On the iPhone and on macOS it is Vision's current revision on the device Vision
/// picks, the one the parity tests measured against the web.
///
/// On the iOS simulator (measured on iOS 26.2 with Xcode 26.2) there is no Neural Engine, only the simulator's GPU and
/// the CPU. There, revisions 3 and 4 fail with Vision error 9, "Could not create inference context", on the default
/// device and on the GPU, and find no code on the CPU. So "Use sample photos" rejected every photo. Revision 2 on the
/// CPU finds both codes of all 12 sample photos. Its constant, `VNDetectBarcodesRequestRevision2`, has been deprecated
/// since iOS 18, so it is written as its number, which keeps the build free of warnings.
private func qrRequest() -> VNDetectBarcodesRequest {
    let request = VNDetectBarcodesRequest()
    #if targetEnvironment(simulator)
    request.revision = 2
    request.symbologies = [.qr]
    let cpu = (try? request.supportedComputeStageDevices[.main])?.first { device in
        if case .cpu = device { true } else { false }
    }
    if let cpu { request.setComputeDevice(cpu, for: .main) }
    #else
    request.symbologies = [.qr]
    #endif
    return request
}

private func centre(_ corners: [CGPoint]) -> CGPoint {
    let n = Double(corners.count)
    return CGPoint(x: corners.reduce(0) { $0 + Double($1.x) } / n, y: corners.reduce(0) { $0 + Double($1.y) } / n)
}

/// Mean length of the polygon's sides, in pixels.
private func meanSide(_ corners: [CGPoint]) -> Double {
    let n = corners.count
    var sum = 0.0
    for i in 0..<n {
        let (a, b) = (corners[i], corners[(i + 1) % n])
        sum += hypot(Double(b.x - a.x), Double(b.y - a.y))
    }
    return sum / Double(n)
}

/// Keeps each symbol once: two detections with the same text whose centres are less than half the side of the one
/// already kept apart are the same symbol, and the first one stays. Port of the web's dedupeDetections: without
/// corners the centre is NaN and nothing counts as repeated.
public func dedupeDetections(_ detections: [QrDetection]) -> [QrDetection] {
    var kept: [QrDetection] = []
    for d in detections {
        let c = centre(d.corners)
        let repeated = kept.contains { k in
            let kc = centre(k.corners)
            return codeUnitEqual(k.text, d.text) && hypot(Double(c.x - kc.x), Double(c.y - kc.y)) < meanSide(k.corners) / 2
        }
        if !repeated { kept.append(d) }
    }
    return kept
}
