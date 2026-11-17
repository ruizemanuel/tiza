import Foundation
import ImageIO
import CoreGraphics
import Vision
// usage: qrmeasure <photo> <boxBandYPreview> <xMinPreview> <xMaxPreview>   (preview = 1400 px wide)
let path = CommandLine.arguments[1]
let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil)!
let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
let W = img.width, H = img.height
var gray = [UInt8](repeating: 0, count: W * H)
let g = CGContext(data: &gray, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
g.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
func px(_ x: Double, _ y: Double) -> Double {  // bilinear, y down
  let x0 = Int(floor(x)), y0 = Int(floor(y)); if x0 < 0 || y0 < 0 || x0 + 1 >= W || y0 + 1 >= H { return 255 }
  let fx = x - Double(x0), fy = y - Double(y0)
  func p(_ a: Int, _ b: Int) -> Double { Double(gray[b * W + a]) }
  return p(x0,y0)*(1-fx)*(1-fy) + p(x0+1,y0)*fx*(1-fy) + p(x0,y0+1)*(1-fx)*fy + p(x0+1,y0+1)*fx*fy
}
// Vision QR
let req = VNDetectBarcodesRequest(); req.symbologies = [.qr]
try! VNImageRequestHandler(cgImage: img, orientation: .up, options: [:]).perform([req])
typealias P = (x: Double, y: Double)
func toPx(_ p: CGPoint) -> P { (Double(p.x) * Double(W), (1 - Double(p.y)) * Double(H)) }
// unit square -> quad (TL,TR,BR,BL) projective map
func squareToQuad(_ q: [P]) -> (Double, Double) -> P {
  let (x0,y0) = q[0], (x1,y1) = q[1], (x2,y2) = q[2], (x3,y3) = q[3]
  let dx1 = x1-x2, dx2 = x3-x2, dy1 = y1-y2, dy2 = y3-y2, sx = x0-x1+x2-x3, sy = y0-y1+y2-y3
  let den = dx1*dy2 - dx2*dy1
  let g = (sx*dy2 - dx2*sy)/den, h = (dx1*sy - sx*dy1)/den
  let a = x1-x0+g*x1, b = x3-x0+h*x3, c = x0, d = y1-y0+g*y1, e = y3-y0+h*y3, f = y0
  return { u, v in let w = g*u + h*v + 1; return ((a*u + b*v + c)/w, (d*u + e*v + f)/w) }
}
func dist(_ a: P, _ b: P) -> Double { hypot(a.x-b.x, a.y-b.y) }
for obs in (req.results ?? []) {
  let q = [obs.topLeft, obs.topRight, obs.bottomRight, obs.bottomLeft].map(toPx)
  let map = squareToQuad(q)
  let m = 0.2, N = 700
  var s = [Double](repeating: 0, count: N*N)
  for j in 0..<N { for i in 0..<N {
    let u = -m + (1+2*m)*Double(i)/Double(N-1), v = -m + (1+2*m)*Double(j)/Double(N-1)
    let p = map(u, v); s[j*N+i] = px(p.x, p.y) } }
  let sorted = s.sorted(); let lo = sorted[N*N/50], hi = sorted[N*N*49/50]; let thr = (lo+hi)/2
  func uOf(_ i: Int) -> Double { -m + (1+2*m)*Double(i)/Double(N-1) }
  var colDark = [Double](repeating: 0, count: N), rowDark = [Double](repeating: 0, count: N)
  for j in 0..<N { for i in 0..<N where s[j*N+i] < thr { colDark[i] += 1; rowDark[j] += 1 } }
  colDark = colDark.map { $0 / Double(N) }; rowDark = rowDark.map { $0 / Double(N) }
  let t = 0.08
  let L = uOf(colDark.firstIndex { $0 > t }!), R = uOf(colDark.lastIndex { $0 > t }!)
  let T = uOf(rowDark.firstIndex { $0 > t }!), B = uOf(rowDark.lastIndex { $0 > t }!)
  let sideTop = dist(q[0], q[1]), sideLeft = dist(q[0], q[3]), sideBottom = dist(q[3], q[2]), sideRight = dist(q[1], q[2])
  let realH = dist(map(L, 0.5), map(R, 0.5)), realV = dist(map(0.5, T), map(0.5, B))
  print("QR \(obs.payloadStringValue ?? "?")")
  print(String(format: "  vision corners TL(%.1f,%.1f) TR(%.1f,%.1f) BR(%.1f,%.1f) BL(%.1f,%.1f)", q[0].x,q[0].y,q[1].x,q[1].y,q[2].x,q[2].y,q[3].x,q[3].y))
  print(String(format: "  vision sides px: top %.1f right %.1f bottom %.1f left %.1f", sideTop, sideRight, sideBottom, sideLeft))
  print(String(format: "  dark extent in vision square units: left %.4f right %.4f top %.4f bottom %.4f (0 and 1 = vision corners)", L, R, T, B))
  print(String(format: "  => edge offsets px (outward +): left %.1f right %.1f top %.1f bottom %.1f", -L*sideTop, (R-1)*sideTop, -T*sideLeft, (B-1)*sideLeft))
  print(String(format: "  measured symbol side px: along u %.1f, along v %.1f (vision: %.1f / %.1f)", realH, realV, (sideTop+sideBottom)/2, (sideLeft+sideRight)/2))
}
// Box borders along a band through the boxes
if CommandLine.arguments.count >= 5 {
  let k = Double(W) / 1400.0
  let yc = Double(CommandLine.arguments[2])! * k, xa = Double(CommandLine.arguments[3])! * k, xb = Double(CommandLine.arguments[4])! * k
  let band = 60.0
  var best: (score: Double, slope: Double, prof: [Double]) = (-1, 0, [])
  for si in -30...30 {
    let slope = Double(si) * 0.001
    var prof = [Double]()
    for x in stride(from: xa, to: xb, by: 1) {
      var d = 0.0, n = 0.0
      for dy in stride(from: -band, through: band, by: 2) { d += px(x, yc + dy + slope*(x-xa)); n += 1 }
      prof.append(d / n)
    }
    let mean = prof.reduce(0,+)/Double(prof.count)
    let score = prof.reduce(0) { $0 + pow(mean - $1, 2) }
    if score > best.score { best = (score, slope, prof) }
  }
  let prof = best.prof; let med = prof.sorted()[prof.count/2]; let mn = prof.min()!
  let thr = (med + mn) / 2
  var runs: [(Int, Int)] = []; var start: Int? = nil
  for (i, v) in prof.enumerated() { if v < thr { if start == nil { start = i } } else if let s0 = start { runs.append((s0, i-1)); start = nil } }
  print(String(format: "Box band: slope %.3f, threshold %.0f (median %.0f, min %.0f)", best.slope, thr, med, mn))
  let r = runs.filter { $0.1 - $0.0 >= 2 }.map { (Double($0.0) + xa, Double($0.1) + xa) }
  print("  dark runs (x from..to px):", r.map { String(format: "%.0f..%.0f", $0.0, $0.1) }.joined(separator: " "))
}
