import Foundation
import ImageIO
import CoreGraphics
import Vision
// Fits the slip homography like TizaCore (raw least squares, h8 = 1) from (a) Vision's QR corners and
// (b) corners refined to the dark extent of each symbol, then finds the printed box borders along the
// box row in slip mm and compares them with the layout (8, 40, 42, 74, ... 176).
let path = CommandLine.arguments[1]
let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil)!
let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
let W = img.width, H = img.height
var gray = [UInt8](repeating: 0, count: W * H)
CGContext(data: &gray, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  .draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
func px(_ x: Double, _ y: Double) -> Double {
  let x0 = Int(floor(x)), y0 = Int(floor(y)); if x0 < 0 || y0 < 0 || x0 + 1 >= W || y0 + 1 >= H { return 255 }
  let fx = x - Double(x0), fy = y - Double(y0)
  func p(_ a: Int, _ b: Int) -> Double { Double(gray[b * W + a]) }
  return p(x0,y0)*(1-fx)*(1-fy) + p(x0+1,y0)*fx*(1-fy) + p(x0,y0+1)*(1-fx)*fy + p(x0+1,y0+1)*fx*fy
}
typealias P = (x: Double, y: Double)
func gauss(_ a0: [[Double]], _ b0: [Double]) -> [Double] {
  var a = a0, b = b0; let n = b.count
  for c in 0..<n { let p = (c..<n).max { abs(a[$0][c]) < abs(a[$1][c]) }!; a.swapAt(c, p); b.swapAt(c, p)
    for r in 0..<n where r != c { let f = a[r][c] / a[c][c]; for k in c..<n { a[r][k] -= f * a[c][k] }; b[r] -= f * b[c] } }
  return (0..<n).map { b[$0] / a[$0][$0] }
}
func solve(_ pairs: [(P, P)]) -> [Double] {
  var ata = [[Double]](repeating: [Double](repeating: 0, count: 8), count: 8); var atb = [Double](repeating: 0, count: 8)
  for (f, t) in pairs { let (x, y) = f, (u, v) = t
    for (row, rhs) in [([x, y, 1, 0, 0, 0, -u*x, -u*y], u), ([0, 0, 0, x, y, 1, -v*x, -v*y], v)] {
      for i in 0..<8 { atb[i] += row[i]*rhs; for j in 0..<8 { ata[i][j] += row[i]*row[j] } } } }
  return gauss(ata, atb) + [1]
}
func apply(_ h: [Double], _ p: P) -> P { let w = h[6]*p.x + h[7]*p.y + h[8]; return ((h[0]*p.x + h[1]*p.y + h[2])/w, (h[3]*p.x + h[4]*p.y + h[5])/w) }
func squareToQuad(_ q: [P]) -> (Double, Double) -> P {
  let (x0,y0) = q[0], (x1,y1) = q[1], (x2,y2) = q[2], (x3,y3) = q[3]
  let dx1: Double = x1 - x2, dx2: Double = x3 - x2, dy1: Double = y1 - y2, dy2: Double = y3 - y2
  let sx: Double = x0 - x1 + x2 - x3
  let sy: Double = y0 - y1 + y2 - y3
  let den: Double = dx1 * dy2 - dx2 * dy1
  let g: Double = (sx * dy2 - dx2 * sy) / den
  let h: Double = (dx1 * sy - sx * dy1) / den
  let a: Double = x1 - x0 + g * x1
  let b: Double = x3 - x0 + h * x3
  let d: Double = y1 - y0 + g * y1
  let e: Double = y3 - y0 + h * y3
  return { u, v in
    let w: Double = g * u + h * v + 1
    let X: Double = a * u + b * v + x0
    let Y: Double = d * u + e * v + y0
    return (X / w, Y / w) }
}
let req = VNDetectBarcodesRequest(); req.symbologies = [.qr]
try! VNImageRequestHandler(cgImage: img, orientation: .up, options: [:]).perform([req])
var vision: [String: [P]] = [:], refined: [String: [P]] = [:]
for obs in req.results ?? [] {
  guard let text = obs.payloadStringValue else { continue }
  let corner = String(text.suffix(1))
  let toPx: (CGPoint) -> P = { pt in
    let x: Double = Double(pt.x) * Double(W)
    let y: Double = (1 - Double(pt.y)) * Double(H)
    return (x: x, y: y) }
  let q: [P] = [obs.topLeft, obs.topRight, obs.bottomRight, obs.bottomLeft].map(toPx)
  let map = squareToQuad(q); let m = 0.2, N = 700
  var s = [Double](repeating: 0, count: N*N)
  for j in 0..<N { for i in 0..<N { let p = map(-m + (1+2*m)*Double(i)/Double(N-1), -m + (1+2*m)*Double(j)/Double(N-1)); s[j*N+i] = px(p.x, p.y) } }
  let sorted = s.sorted(); let thr = (sorted[N*N/50] + sorted[N*N*49/50]) / 2
  var col = [Double](repeating: 0, count: N), row = [Double](repeating: 0, count: N)
  for j in 0..<N { for i in 0..<N where s[j*N+i] < thr { col[i] += 1; row[j] += 1 } }
  func u(_ i: Int) -> Double { -m + (1+2*m)*Double(i)/Double(N-1) }
  let t = 0.08 * Double(N)
  let L = u(col.firstIndex { $0 > t }!), R = u(col.lastIndex { $0 > t }!), T = u(row.firstIndex { $0 > t }!), B = u(row.lastIndex { $0 > t }!)
  vision[corner] = q; refined[corner] = [map(L, T), map(R, T), map(R, B), map(L, B)]
}

let layoutQR: [String: [P]] = ["A": [(8,8),(26,8),(26,26),(8,26)], "B": [(184,73),(202,73),(202,91),(184,91)]]
func inv(_ h: [Double]) -> [Double] {
  let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7], i = h[8]
  let A = e*i - f*hh, B = -(d*i - f*g), C = d*hh - e*g
  let det = a*A + b*B + c*C
  let r0: [Double] = [A, -(b*i - c*hh), b*f - c*e]
  let r1: [Double] = [B, a*i - c*g, -(a*f - c*d)]
  let r2: [Double] = [C, -(a*hh - b*g), a*e - b*d]
  return (r0 + r1 + r2).map { $0 / det }
}
let pairs = ["A", "B"].flatMap { k in zip(layoutQR[k]!, vision[k]!).map { ($0, $1) } }
let hq = solve(pairs)
// darkest position near an expected coordinate, along x (vertical border) or y (horizontal edge), averaged over a band
func darkestX(near x0: Double, yFrom: Double, yTo: Double) -> Double {
  var best = (x: x0, d: 1e9)
  for x in stride(from: x0 - 0.8, through: x0 + 0.8, by: 0.02) {
    var s = 0.0, n = 0.0
    for y in stride(from: yFrom, through: yTo, by: 0.25) { let p = apply(hq, (x, y)); s += px(p.x, p.y); n += 1 }
    if s / n < best.d { best = (x, s / n) } }
  return best.x
}
func darkestY(near y0: Double, xFrom: Double, xTo: Double) -> Double {
  var best = (y: y0, d: 1e9)
  for y in stride(from: y0 - 2.5, through: y0 + 2.5, by: 0.02) {
    var s = 0.0, n = 0.0
    for x in stride(from: xFrom, through: xTo, by: 0.25) { let p = apply(hq, (x, y)); s += px(p.x, p.y); n += 1 }
    if s / n < best.d { best = (y, s / n) } }
  return best.y
}
// approximate border positions in the QR-fit frame (from the first pass), refined per height band
let approx = CommandLine.arguments.count > 2 ? CommandLine.arguments[2].split(separator: ",").map { Double($0)! } : []
var boxPairs: [(P, P)] = []
for k in 0..<5 {
  let xl0 = approx[2*k], xr0 = approx[2*k+1]
  let top = darkestY(near: 69, xFrom: xl0 + 6, xTo: xr0 - 6), bottom = darkestY(near: 91, xFrom: xl0 + 6, xTo: xr0 - 6)
  // border x at two heights, extrapolated to the top and bottom edges
  let lU = darkestX(near: xl0, yFrom: 71, yTo: 75), lD = darkestX(near: xl0, yFrom: 85, yTo: 89)
  let rU = darkestX(near: xr0, yFrom: 71, yTo: 75), rD = darkestX(near: xr0, yFrom: 85, yTo: 89)
  func at(_ u: Double, _ d: Double, _ y: Double) -> Double { u + (d - u) * (y - 73) / 14 }
  let lx = 8 + 34 * Double(k), rx = lx + 32
  let corners: [(P, P)] = [((lx, 69), (at(lU, lD, top), top)), ((rx, 69), (at(rU, rD, top), top)), ((rx, 91), (at(rU, rD, bottom), bottom)), ((lx, 91), (at(lU, lD, bottom), bottom))]
  for (layoutPt, fitPt) in corners { boxPairs.append((layoutPt, apply(hq, fitPt))) }
  print(String(format: "box %d in QR-fit mm: left %.2f right %.2f top %.2f bottom %.2f", k + 1, (lU+lD)/2, (rU+rD)/2, top, bottom))
}
let hb = solve(boxPairs)
let resid = boxPairs.map { let p = apply(hb, $0.0); return hypot(p.x - $0.1.x, p.y - $0.1.y) }
print(String(format: "box-anchored fit: 20 box corners, max residual %.2f px", resid.max()!))
let hbi = inv(hb)
for k in ["A", "B"] {
  let m = vision[k]!.map { apply(hbi, $0) }
  print("QR \(k) Vision corners in box-anchored slip mm (layout \(layoutQR[k]!.map { "(\(Int($0.x)),\(Int($0.y)))" }.joined(separator: " "))):")
  print("   ", m.map { String(format: "(%.2f, %.2f)", $0.x, $0.y) }.joined(separator: " "))
  let side = (hypot(m[1].x-m[0].x, m[1].y-m[0].y) + hypot(m[2].x-m[3].x, m[2].y-m[3].y)) / 2
  let sideV = (hypot(m[3].x-m[0].x, m[3].y-m[0].y) + hypot(m[2].x-m[1].x, m[2].y-m[1].y)) / 2
  print(String(format: "    side: %.2f mm across, %.2f mm down", side, sideV))
}
