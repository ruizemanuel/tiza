import Foundation
import ImageIO
import CoreGraphics
import UniformTypeIdentifiers
import Vision
let src = CGImageSourceCreateWithData(try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])) as CFData, nil)!
let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
let raw = props[kCGImagePropertyOrientation] as? UInt32 ?? 1
print("orientation tag:", raw)
let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
print("raw pixels:", img.width, "x", img.height)
func save(_ i: CGImage, _ p: String) {
  let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: p) as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(d, i, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary); CGImageDestinationFinalize(d)
}
let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 1200]
save(CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)!, CommandLine.arguments[2] + "-raw.jpg")
var o2 = opts; o2[kCGImageSourceCreateThumbnailWithTransform] = true
save(CGImageSourceCreateThumbnailAtIndex(src, 0, o2 as CFDictionary)!, CommandLine.arguments[2] + "-oriented.jpg")
for o in [CGImagePropertyOrientation.up, CGImagePropertyOrientation(rawValue: raw)!] {
  let r = VNRecognizeTextRequest(); r.recognitionLevel = .accurate; r.recognitionLanguages = ["es-ES","en-US"]; r.usesLanguageCorrection = false
  try! VNImageRequestHandler(cgImage: img, orientation: o, options: [:]).perform([r])
  let lines = (r.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }.compactMap { $0.topCandidates(1).first?.string }
  print("orientation \(o.rawValue): \(lines.count) lines:", lines.prefix(12).joined(separator: " | "))
}
