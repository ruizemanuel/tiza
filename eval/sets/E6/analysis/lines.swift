import Foundation
import ImageIO
import CoreGraphics
// For each crop: columns and rows whose mean darkness stands out (printed border lines), in px (10 px = 1 mm).
for p in CommandLine.arguments.dropFirst() {
  let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: p) as CFURL, nil)!; let img = CGImageSourceCreateImageAtIndex(s, 0, nil)!
  let w = img.width, h = img.height
  var buf = [UInt8](repeating: 0, count: w * h)
  let ctx = CGContext(data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
  func col(_ x: Int) -> Double { (0..<h).reduce(0.0) { $0 + Double(buf[$1 * w + x]) } / Double(h) }
  func row(_ y: Int) -> Double { (0..<w).reduce(0.0) { $0 + Double(buf[y * w + $1]) } / Double(w) }
  let cols = (0..<w).map(col), rows = (0..<h).map(row)
  let cm = cols.sorted()[w / 2], rm = rows.sorted()[h / 2]
  let dc = (0..<w).filter { cols[$0] < cm - 25 }, dr = (0..<h).filter { rows[$0] < rm - 25 }
  print((p as NSString).pathComponents.suffix(2).joined(separator: "/"), "\(w)x\(h)", "dark cols:", dc, "dark rows:", dr)
}
