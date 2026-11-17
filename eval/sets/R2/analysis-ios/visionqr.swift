// Mac side of the iOS R2 measurement (task 11, step 6).
//
//   visionqr qr <out.json> <rgba-dir> <photo.jpg>...
//     For each photo: the QR detections exactly as TizaLab's E6 makes them (SlipExperiments.detectQrCodes and
//     dedupe: Vision, `.up`, the file's pixels without its EXIF orientation), written to <out.json>, and the
//     decoded pixels written to <rgba-dir>/<name>.rgba.
//   visionqr rgba <rgba-dir> <image.png>...
//     Decoded pixels of each image (the crops E6 saved on the iPhone) to <rgba-dir>/<folder>-<name>.rgba.
//
// A .rgba file is width and height as two little-endian UInt32, then width*height RGBA bytes in sRGB.
import CoreGraphics
import Foundation
import ImageIO
import Vision

func image(at path: String) -> (CGImage, UInt32) {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { fatalError("cannot open \(path)") }
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    return (image, properties?[kCGImagePropertyOrientation] as? UInt32 ?? 1)
}

func writeRGBA(_ image: CGImage, to path: String) {
    let w = image.width
    let h = image.height
    var bytes = [UInt8](repeating: 0, count: w * h * 4)
    let context = CGContext(
        data: &bytes, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    var header = [UInt32(w).littleEndian, UInt32(h).littleEndian]
    var data = Data(bytes: &header, count: 8)
    data.append(contentsOf: bytes)
    try! data.write(to: URL(fileURLWithPath: path))
}

struct Detection: Codable { let text: String; let corners: [[Double]] }
struct PhotoQr: Codable { let photo: String; let width: Int; let height: Int; let exifOrientation: UInt32; let detections: [Detection] }

/// Same as SlipExperiments.detectQrCodes: corners in pixels, Y down, topLeft, topRight, bottomRight, bottomLeft.
func detect(_ photo: CGImage) -> [Detection] {
    let request = VNDetectBarcodesRequest()
    request.symbologies = [.qr]
    try! VNImageRequestHandler(cgImage: photo, orientation: .up, options: [:]).perform([request])
    let w = Double(photo.width)
    let h = Double(photo.height)
    return (request.results ?? []).compactMap { o in
        guard let text = o.payloadStringValue else { return nil }
        let corners = [o.topLeft, o.topRight, o.bottomRight, o.bottomLeft].map { [Double($0.x) * w, (1 - Double($0.y)) * h] }
        return Detection(text: text, corners: corners)
    }
}

/// Same as SlipExperiments.dedupe.
func dedupe(_ detections: [Detection]) -> [Detection] {
    func centroid(_ c: [[Double]]) -> [Double] { [c.map { $0[0] }.reduce(0, +) / 4, c.map { $0[1] }.reduce(0, +) / 4] }
    func dist(_ a: [Double], _ b: [Double]) -> Double { hypot(a[0] - b[0], a[1] - b[1]) }
    func perimeter(_ c: [[Double]]) -> Double { (0..<4).map { dist(c[$0], c[($0 + 1) % 4]) }.reduce(0, +) }
    var kept: [Detection] = []
    for d in detections {
        let duplicate = kept.contains { k in
            k.text == d.text && k.corners.count == 4 && d.corners.count == 4
                && dist(centroid(k.corners), centroid(d.corners)) < 0.5 * perimeter(k.corners) / 4
        }
        if !duplicate { kept.append(d) }
    }
    return kept
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "qr":
    let out = args[2]
    let dir = args[3]
    var photos: [PhotoQr] = []
    for path in args[4...] {
        let (photo, orientation) = image(at: path)
        let name = (path as NSString).lastPathComponent
        photos.append(PhotoQr(photo: name, width: photo.width, height: photo.height, exifOrientation: orientation, detections: dedupe(detect(photo))))
        writeRGBA(photo, to: "\(dir)/\((name as NSString).deletingPathExtension).rgba")
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try! encoder.encode(photos).write(to: URL(fileURLWithPath: out))
case "rgba":
    let dir = args[2]
    for path in args[3...] {
        let url = URL(fileURLWithPath: path)
        let folder = url.deletingLastPathComponent().lastPathComponent
        writeRGBA(image(at: path).0, to: "\(dir)/\(folder)-\(url.deletingPathExtension().lastPathComponent).rgba")
    }
default:
    print("usage: visionqr qr <out.json> <rgba-dir> <photo>... | visionqr rgba <rgba-dir> <image>...")
}
