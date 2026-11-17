import Foundation
import ImageIO
// Lossless copy without the GPS dictionary: the JPEG data is not re-encoded.
let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, nil)!
let type = CGImageSourceGetType(src)!
let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[2]) as CFURL, type, 1, nil)!
var err: Unmanaged<CFError>?
let ok = CGImageDestinationCopyImageSource(dst, src, [kCGImageMetadataShouldExcludeGPS: true] as CFDictionary, &err)
print(ok ? "ok" : "failed: \(String(describing: err?.takeRetainedValue()))")
