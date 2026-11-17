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
func report(_ name: String, _ corners: [String: [P]]) {
  let pairs = ["A", "B"].flatMap { k in zip(layoutQR[k]!, corners[k]!).map { ($0, $1) } }
  let h = solve(pairs)
  let residual = pairs.map { let p = apply(h, $0.0); return hypot(p.x - $0.1.x, p.y - $0.1.y) }.max()!
  // darkness profile along slip x, averaged over slip y 73..87 (inside the boxes, away from labels)
  var prof: [(x: Double, d: Double)] = []
  for xi in stride(from: 2.0, through: 182.0, by: 0.05) {
    var sum = 0.0, n = 0.0
    for y in stride(from: 73.0, through: 87.0, by: 0.25) { let p = apply(h, (xi, y)); sum += px(p.x, p.y); n += 1 }
    prof.append((xi, sum / n))
  }
  let med = prof.map(\.d).sorted()[prof.count / 2], mn = prof.map(\.d).min()!, thr = (med + mn) / 2
  var runs: [(Double, Double)] = []; var start: Double? = nil
  for p in prof { if p.d < thr { if start == nil { start = p.x } } else if let s0 = start { runs.append((s0, p.x)); start = nil } }
  runs = runs.filter { $0.1 - $0.0 >= 0.15 }
  let near = prof.filter { $0.x >= 2 && $0.x <= 12 }
  let darkest = near.min { $0.d < $1.d }!
  print(String(format: "  darkest point in slip x 2..12 mm: x %.2f d %.0f (threshold %.0f, median %.0f)", darkest.x, darkest.d, thr, med))
  let expected = [8.0, 40, 42, 74, 76, 108, 110, 142, 144, 176]
  print(String(format: "\(name): residual %.3f px", residual))
  let centers = runs.map { ($0.0 + $0.1) / 2 }
  print("  border centers (slip mm):", centers.map { String(format: "%.2f", $0) }.joined(separator: " "))
  var diffs: [String] = []
  for e in expected { if let c = centers.min(by: { abs($0 - e) < abs($1 - e) }), abs(c - e) < 5 { diffs.append(String(format: "%.0f:%+.2f", e, c - e)) } else { diffs.append(String(format: "%.0f:none", e)) } }
  print("  measured - layout (mm):", diffs.joined(separator: " "))
}
print("photo:", (path as NSString).lastPathComponent, "\(W)x\(H)")
report("vision corners ", vision)
report("refined corners", refined)
for k in ["A", "B"] { let v = vision[k]!, r = refined[k]!
  print("  QR \(k) refined - vision (px):", zip(v, r).map { String(format: "(%+.1f,%+.1f)", $1.x - $0.x, $1.y - $0.y) }.joined(separator: " ")) }
