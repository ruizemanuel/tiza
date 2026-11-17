import Foundation
import ImageIO
import CoreGraphics
func pixels(_ p: String) -> [UInt8] {
  let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: p) as CFURL, nil)!; let i = CGImageSourceCreateImageAtIndex(s, 0, nil)!
  var b = [UInt8](repeating: 0, count: i.width * i.height * 4)
  CGContext(data: &b, width: i.width, height: i.height, bitsPerComponent: 8, bytesPerRow: i.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!.draw(i, in: CGRect(x: 0, y: 0, width: i.width, height: i.height))
  return b
}
print(pixels(CommandLine.arguments[1]) == pixels(CommandLine.arguments[2]) ? "pixels identical" : "pixels DIFFER")
