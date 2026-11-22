import CoreGraphics
import Foundation
import Testing
import TizaCore

// One test per `it` of web/test/{warp,boxEdges,refine,boxFit,montage,rectifySlip}.test.ts, with the same name and the
// same assertions. The names stay in Spanish so that each test can be found next to its original.

private let layout = SlipLayout.t1

@Suite struct ImagingTests {}

private func refinedParts(_ r: Refinement?) -> (slipToImage: [Double], residualMm: Double, boxesUsed: [Int], vertices: Int, rejected: Int)? {
    if case .refined(let h, let residualMm, let boxesUsed, let vertices, let rejected)? = r {
        return (h, residualMm, boxesUsed, vertices, rejected)
    }
    return nil
}

private func failureOf(_ r: Result<RectifiedSlip, RectifyFailure>) -> RectifyFailure? {
    if case .failure(let reason) = r { return reason }
    return nil
}

private func value(_ b: BoxEdgeOffsets, _ side: Side) -> Double? {
    switch side {
    case .left: b.left
    case .right: b.right
    case .top: b.top
    case .bottom: b.bottom
    }
}

private func inset(_ r: CGRect, _ mm: Double) -> CGRect {
    rect(r.origin.x + mm, r.origin.y + mm, r.size.width - 2 * mm, r.size.height - 2 * mm)
}

// MARK: - warp.test.ts
// paintSlip(h): a synthetic 1400 x 760 px photo, white background, where box i of T1, projected with the homography
// h, is painted (40i + 40, 0, 0).

extension ImagingTests {
    @Suite("warp") struct WarpTests {
        let boxes = t1Boxes()

        @Test("recorta cada casillero con su color, a 10 px por mm") func cropsEachBoxWithItsColour() {
            let h: [Double] = [6, 0, 50, 0, 6, 70, 0, 0, 1]
            let photo = paintSlip(h)
            for (i, b) in boxes.enumerated() {
                let out = warpRegion(photo, h, rect(b.origin.x + 1.5, b.origin.y + 1.5, b.size.width - 3, b.size.height - 3), pxPerMm: 10)
                #expect([out.width, out.height] == [290, 190] as [Int])
                #expect(pixelAt(out, 145, 95) == [40 * i + 40, 0, 0, 255])
                #expect(pixelAt(out, 2, 2) == [40 * i + 40, 0, 0, 255])
            }
        }

        @Test("da el mismo recorte con la foto cabeza abajo") func sameCropUpsideDown() {
            let h: [Double] = [-6, 0, 1310, 0, -6, 664, 0, 0, 1]
            let out = warpRegion(paintSlip(h), h, boxes[3], pxPerMm: 10)
            #expect(pixelAt(out, 160, 110) == [160, 0, 0, 255])
        }

        @Test("mide la escala de la foto") func measuresPhotoScale() {
            #expect(abs(photoScaleAt([6, 0, 50, 0, 6, 70, 0, 0, 1], boxes[0]) - 6) < 0.0005)
        }

        @Test("mide la escala por la dirección más comprimida") func scaleUsesMostCompressedDirection() {
            #expect(abs(photoScaleAt([6, 0, 50, 0, 4, 70, 0, 0, 1], boxes[0]) - 4) < 0.0005)
        }

        @Test("pinta de blanco opaco lo que cae fuera de la foto") func outsideIsOpaqueWhite() {
            let h: [Double] = [6, 0, -100, 0, 6, 70, 0, 0, 1]
            let out = warpRegion(paintSlip(h), h, rect(0, 69, 10, 10), pxPerMm: 10)
            #expect(pixelAt(out, 5, 5) == [255, 255, 255, 255])
        }
    }
}

// MARK: - boxEdges.test.ts

private let TOLERANCE_MM = 0.2

private func offsets(_ e: BoxEdges, _ edge: Side) -> [Double?] {
    e.boxes.map { value($0, edge) }
}

private func expectNear(_ values: [Double?], _ target: Double, sourceLocation: SourceLocation = #_sourceLocation) {
    for v in values {
        #expect(v != nil, sourceLocation: sourceLocation)
        if let v { #expect(abs(v - target) <= TOLERANCE_MM, "\(v) vs \(target)", sourceLocation: sourceLocation) }
    }
}

private let W = Double(layout.slipSize.width) * PX
private let HH = Double(layout.slipSize.height) * PX
/// The same slip photographed upside down.
private let DOWN: [Double] = [-PX, 0, W, 0, -PX, HH, 0, 0, 1]

private struct EdgeTruth { var left: Double; var right: Double; var top: Double; var bottom: Double }

private func truthValue(_ t: EdgeTruth, _ side: Side) -> Double {
    switch side {
    case .left: t.left
    case .right: t.right
    case .top: t.top
    case .bottom: t.bottom
    }
}

/// Where the midpoint of each printed edge falls on the slip rectified with `h`, minus its place in the layout.
private func truthOffsets(_ h: [Double], _ truth: [Double]) -> [EdgeTruth] {
    let back = invert(h)
    func at(_ x: Double, _ y: Double) -> (dx: Double, dy: Double) {
        let r = applyHomography(back, applyHomography(truth, CGPoint(x: x, y: y)))
        return (Double(r.x) - x, Double(r.y) - y)
    }
    return t1Boxes().map { b in
        let (x, y, w, h) = (Double(b.origin.x), Double(b.origin.y), Double(b.size.width), Double(b.size.height))
        return EdgeTruth(left: at(x, y + h / 2).dx, right: at(x + w, y + h / 2).dx, top: at(x + w / 2, y).dy, bottom: at(x + w / 2, y + h).dy)
    }
}

/// Each measured edge is within ±0.2 mm of the truth (never ~2 mm off, the neighbour's edge), and each edge whose truth
/// falls well inside the ±6 mm search (|truth| ≤ 5.5) is measured.
private func expectTruthOrNull(_ e: BoxEdges, _ truth: [EdgeTruth], sourceLocation: SourceLocation = #_sourceLocation) {
    for (k, t) in truth.enumerated() {
        for edge in Side.allCases {
            let m = value(e.boxes[k], edge)
            let where_ = Comment(rawValue: "casillero \(k + 1) \(edge): medido \(String(describing: m)), verdad \(truthValue(t, edge))")
            if let m { #expect(abs(m - truthValue(t, edge)) <= TOLERANCE_MM, where_, sourceLocation: sourceLocation) }
            if abs(truthValue(t, edge)) <= 5.5 { #expect(m != nil, where_, sourceLocation: sourceLocation) }
        }
    }
}

/// The dotted cut line under the slip (slipSvg: grey, 0.2 mm, 1 mm dashes every 2.5 mm), 8 mm below the bottom edge.
private func drawCutLine(_ buf: inout PixelBuffer) {
    var x = 0.0
    while x < Double(layout.slipSize.width) {
        fillRect(&buf, rect(x, Double(layout.slipSize.height) - 0.1, 1, 0.2), BOX_GRAY)
        x += 2.5
    }
}

/// The homography matchSlip solves with QR A turned `degA` and QR B turned `degB`, and its residual in mm.
private func tiltedBoth(_ degA: Double, _ degB: Double) -> (h: [Double], residualMm: Double) {
    let pairs = layout.qrCorners(.a).map { (from: $0, to: applyHomography(H, rotateAboutQr(layout.qrA, degA)($0))) }
        + layout.qrCorners(.b).map { (from: $0, to: applyHomography(H, rotateAboutQr(layout.qrB, degB)($0))) }
    let h = try! solveHomography(pairs)
    var r = 0.0
    for (from, to) in pairs {
        let q = applyHomography(h, from)
        r = max(r, hypot(Double(q.x - to.x), Double(q.y - to.y)))
    }
    return (h, r / PX)
}

private let CROP_W = layout.box.width - 2 * layout.cropInset
private let CROP_H = layout.box.height - 2 * layout.cropInset
private let NO_INTRUSION = CropIntrusion(left: false, right: false, top: false, bottom: false)
private let half = STROKE_MM / 2

/// A 0.4 mm grey border, tilted `deg` degrees, through `at` in the middle of the crop: steps of 0.1 mm.
private func tiltedBorder(_ buf: inout PixelBuffer, vertical: Bool, _ at: Double, _ deg: Double) {
    let slope = tan((deg * Double.pi) / 180)
    let length = vertical ? CROP_H : CROP_W
    var t = 0.0
    while t < length {
        let n = at + (t - length / 2) * slope
        fillRect(&buf, vertical ? rect(n - half, t, STROKE_MM, 0.1) : rect(t, n - half, 0.1, STROKE_MM), BOX_GRAY)
        t += 0.1
    }
}

private func intrusion(_ side: Side) -> CropIntrusion {
    var c = NO_INTRUSION
    switch side {
    case .left: c.left = true
    case .right: c.right = true
    case .top: c.top = true
    case .bottom: c.bottom = true
    }
    return c
}

extension ImagingTests {
    @Suite("boxEdges") struct BoxEdgesTests {
        @Test("casilleros en su lugar: todos los bordes dentro de ±0,2 mm") func boxesInPlace() throws {
            var photo = blankPhoto()
            drawBoxes(&photo)
            let e = measureBoxEdges(photo, H, boxCount: 5)
            #expect(e.boxes.count == 5)
            for edge in Side.allCases { expectNear(offsets(e, edge), 0) }
            #expect(e.missing == 0)
            let maxAbs = try #require(e.maxAbsMm)
            #expect(maxAbs <= TOLERANCE_MM)
        }

        @Test("casilleros corridos +2 mm en x: izquierdo y derecho cerca de +2, superior e inferior cerca de 0") func shiftedTwoMmInX() {
            var photo = blankPhoto()
            drawBoxes(&photo, dx: 2, dy: 0)
            let e = measureBoxEdges(photo, H, boxCount: 5)
            expectNear(offsets(e, .left), 2)
            expectNear(offsets(e, .right), 2)
            expectNear(offsets(e, .top), 0)
            expectNear(offsets(e, .bottom), 0)
            #expect(abs((e.maxAbsMm ?? 0) - 2) <= TOLERANCE_MM)
        }

        @Test("casilleros corridos -1,5 mm en y: superior e inferior cerca de -1,5, con signo") func shiftedInY() {
            var photo = blankPhoto()
            drawBoxes(&photo, dx: 0, dy: -1.5)
            let e = measureBoxEdges(photo, H, boxCount: 5)
            expectNear(offsets(e, .top), -1.5)
            expectNear(offsets(e, .bottom), -1.5)
            expectNear(offsets(e, .left), 0)
            expectNear(offsets(e, .right), 0)
        }

        @Test("un trazo manuscrito oscuro a 3 mm del borde izquierdo no gana: el borde se sigue midiendo") func darkStrokeNearLeftEdge() {
            var photo = blankPhoto()
            drawBoxes(&photo)
            // Darker than the printed stroke and longer than the central 60 % of the edge: in the mean it weighs more.
            for i in [0, 2] {
                let b = t1Boxes()[i]
                fillRect(&photo, rect(b.origin.x + 3 - 0.3, b.origin.y + 2, 0.6, b.size.height - 4), INK)
            }
            let e = measureBoxEdges(photo, H, boxCount: 5)
            for edge in Side.allCases { expectNear(offsets(e, edge), 0) }
        }

        @Test("un corrimiento que cambia a lo largo de la fila, con escritura a 1 mm del borde derecho") func driftAlongTheRow() {
            // As in the Mac photos: -3 mm at box 1, falling in a straight line to 0 at the right edge of box 5.
            let drift = { (x: Double) in (-3 * (176 - x)) / 168 }
            var photo = blankPhoto()
            drawBoxes(&photo, dx: drift)
            for b in t1Boxes() {
                let right = Double(b.origin.x + b.size.width)
                fillRect(&photo, rect(right + drift(right) - 1 - 0.25, b.origin.y + 5, 0.5, 12), INK)
            }
            let e = measureBoxEdges(photo, H, boxCount: 5)
            for (i, b) in t1Boxes().enumerated() {
                expectNear([e.boxes[i].left], drift(b.origin.x))
                expectNear([e.boxes[i].right], drift(b.origin.x + b.size.width))
                expectNear([e.boxes[i].top, e.boxes[i].bottom], 0)
            }
            #expect(abs((e.maxAbsMm ?? 0) - 3) <= TOLERANCE_MM)
        }

        @Test("un papel combado: el corrimiento hace una curva, con escritura a 1 mm del borde derecho") func bowedPaper() {
            // -0.4 mm at the ends of the row and -1 mm in the middle.
            let bow = { (x: Double) in 0.6 * pow((x - 92) / 84, 2) - 1 }
            var photo = blankPhoto()
            drawBoxes(&photo, dx: bow)
            for b in t1Boxes() {
                let right = Double(b.origin.x + b.size.width)
                fillRect(&photo, rect(right + bow(right) - 1 - 0.25, b.origin.y + 5, 0.5, 12), INK)
            }
            let e = measureBoxEdges(photo, H, boxCount: 5)
            for (i, b) in t1Boxes().enumerated() {
                expectNear([e.boxes[i].left], bow(b.origin.x))
                expectNear([e.boxes[i].right], bow(b.origin.x + b.size.width))
            }
        }

        @Test("sin trazo: null en cada borde y maxAbsMm null") func noStroke() {
            let e = measureBoxEdges(blankPhoto(), H, boxCount: 5)
            #expect(e.boxes == Array(repeating: BoxEdgeOffsets(left: nil, right: nil, top: nil, bottom: nil), count: 5))
            #expect(e.missing == 20)
            #expect(e.maxAbsMm == nil)
        }

        @Test("un casillero sin trazo: null solo en ese casillero, sin tomar el borde del vecino") func oneBoxWithoutStroke() {
            var photo = blankPhoto()
            drawBoxes(&photo, dx: 0, dy: 0, skip: [2])
            let e = measureBoxEdges(photo, H, boxCount: 5)
            #expect(e.boxes[2] == BoxEdgeOffsets(left: nil, right: nil, top: nil, bottom: nil))
            let others = e.boxes.enumerated().filter { $0.offset != 2 }.map(\.element)
            for edge in Side.allCases { expectNear(others.map { value($0, edge) }, 0) }
            #expect(e.missing == 4)
            #expect(e.maxAbsMm == nil)
        }

        @Test("mide con 3 casilleros y con la homografía corrida 1 mm") func threeBoxesShiftedHomography() {
            // The homography takes slip mm x to pixel 10x + 10: what is drawn at x lands at x - 1.
            var photo = blankPhoto()
            drawBoxes(&photo)
            let shifted: [Double] = [PX, 0, PX, 0, PX, 0, 0, 0, 1]
            let e = measureBoxEdges(photo, shifted, boxCount: 3)
            #expect(e.boxes.count == 3)
            expectNear(offsets(e, .left), -1)
            expectNear(offsets(e, .right), -1)
            expectNear(offsets(e, .top), 0)
        }

        // --- Wrong homographies, like those from a QR detected tilted (review probes, round 1). ---

        @Test("corrimientos uniformes de 4,2, 5 y -4,5 mm: se miden, sin tomar el borde del vecino") func uniformShifts() {
            var photo = blankPhoto()
            drawBoxes(&photo)
            for dx in [4.2, 5, -4.5] {
                let h: [Double] = [PX, 0, -dx * PX, 0, PX, 0, 0, 0, 1] // what is drawn at x lands at x + dx
                let e = measureBoxEdges(photo, h, boxCount: 5)
                expectNear(offsets(e, .left), dx)
                expectNear(offsets(e, .right), dx)
                expectNear(offsets(e, .top), 0)
                expectNear(offsets(e, .bottom), 0)
            }
        }

        @Test("QR A inclinado 6° y -7°: cada borde, su verdad o null; nunca el borde del vecino") func qrATilted() {
            var photo = blankPhoto()
            drawBoxes(&photo)
            for deg in [6.0, -7] {
                let h = tilted(H, .a, deg)
                expectTruthOrNull(measureBoxEdges(photo, h, boxCount: 5), truthOffsets(h, H))
            }
        }

        @Test("QR B inclinado 4°: el superior y el inferior se ajustan por separado") func qrBTilted() {
            var photo = blankPhoto()
            drawBoxes(&photo)
            let h = tilted(H, .b, 4)
            let truth = truthOffsets(h, H)
            #expect(truth[0].bottom - truth[0].top > 0.9) // the bottom edge of box 1 shifts ~1 mm more
            expectTruthOrNull(measureBoxEdges(photo, h, boxCount: 5), truth)
        }

        @Test("foto cabeza abajo: exacta y con el QR A inclinado 2°") func upsideDownPhoto() {
            var up = blankPhoto()
            drawBoxes(&up)
            let n = up.width * up.height
            var data = [UInt8](repeating: 0, count: up.data.count)
            for i in 0..<n { for c in 0..<4 { data[(n - 1 - i) * 4 + c] = up.data[i * 4 + c] } }
            let down = PixelBuffer(width: up.width, height: up.height, data: data)
            let exact = measureBoxEdges(down, DOWN, boxCount: 5)
            for edge in Side.allCases { expectNear(offsets(exact, edge), 0) }
            let h = tilted(DOWN, .a, 2)
            expectTruthOrNull(measureBoxEdges(down, h, boxCount: 5), truthOffsets(h, DOWN))
        }

        // --- Review round 2: beyond 6 mm with writing near the edges, and the cut line. ---

        @Test("prueba 50 de la revisión: el casillero 1 más allá de 6 mm, con escritura; cada borde, su verdad o null")
        func reviewProbe50() throws {
            // Same generator and same draw order as review probe 4 (section D, writing 1.2 mm from the edges): the draws
            // of probes 0 to 49 are repeated without painting and probe 50 is painted.
            var seed: UInt32 = 12345
            func rnd() -> Double {
                seed = seed &* 1664525 &+ 1013904223
                return Double(seed) / 4294967296
            }
            func between(_ a: Double, _ b: Double) -> Double { a + rnd() * (b - a) }
            let margin = 1.2
            let boxes = t1Boxes()
            var photo: PixelBuffer?
            var h: [Double]?
            var degs: [Double] = [0, 0]
            for t in 0...50 {
                let degA = between(-6.5, 6.5)
                let degB = between(-5, 5)
                let fit = tiltedBoth(degA, degB)
                if fit.residualMm > 1.5 { continue }
                var strokes: [CGRect] = []
                for b in boxes {
                    let (bx, by, bw, bh) = (Double(b.origin.x), Double(b.origin.y), Double(b.size.width), Double(b.size.height))
                    let n = 4 + Int((rnd() * 9).rounded(.down))
                    for _ in 0..<n {
                        let len = between(2, 9)
                        let thick = between(0.4, 0.9)
                        if rnd() < 0.5 {
                            let x = between(bx + margin, bx + bw - margin - thick)
                            let y = between(by + margin, by + bh - margin - len)
                            strokes.append(rect(x, y, thick, len))
                        } else {
                            let x = between(bx + margin, bx + bw - margin - len)
                            let y = between(by + margin, by + bh - margin - thick)
                            strokes.append(rect(x, y, len, thick))
                        }
                    }
                }
                if t == 50 {
                    var p = blankPhoto(110)
                    drawBoxes(&p)
                    drawCutLine(&p)
                    for r in strokes { fillRect(&p, r, INK) }
                    photo = p
                    h = fit.h
                    degs = [degA, degB]
                }
            }
            #expect(abs(degs[0] - -5.68) < 0.005 && abs(degs[1] - -0.87) < 0.005, "\(degs)")
            let fitH = try #require(h)
            let truth = truthOffsets(fitH, H)
            #expect(truth[0].left < -6) // the left edge of box 1 falls outside the search
            let e = measureBoxEdges(try #require(photo), fitH, boxCount: 5)
            for (k, t) in truth.enumerated() {
                for edge in Side.allCases {
                    if let m = value(e.boxes[k], edge) {
                        #expect(abs(m - truthValue(t, edge)) <= 0.25, "casillero \(k + 1) \(edge): medido \(m), verdad \(truthValue(t, edge))")
                    }
                }
            }
            #expect(e.boxes[0].left == nil)
            // What is not ambiguous is still measured: boxes 3 to 5.
            for k in [2, 3, 4] { for edge in Side.allCases { #expect(value(e.boxes[k], edge) != nil, "casillero \(k + 1) \(edge)") } }
        }

        @Test("la línea de corte no se toma por el borde inferior con los casilleros 3 mm más arriba") func cutLineIsNotTheBottomEdge() {
            var photo = blankPhoto(110)
            drawBoxes(&photo)
            drawCutLine(&photo)
            let e = measureBoxEdges(photo, [PX, 0, 0, 0, PX, 3 * PX, 0, 0, 1], boxCount: 5) // what is drawn at y lands at y - 3
            for b in e.boxes {
                // The cut line would land at +5: ambiguous with the edge, null. Never the cut line.
                if let bottom = b.bottom { #expect(abs(bottom + 3) <= TOLERANCE_MM) }
            }
            expectNear(offsets(e, .top), -3)
            expectNear(offsets(e, .left), 0)
            expectNear(offsets(e, .right), 0)
        }

        @Test("un trazo corto a 2 mm adentro de un borde no hace par con él: el borde se sigue midiendo") func shortStrokeDoesNotPair() {
            // 6 mm long: it does not cross the whole averaged span, so it is not an edge candidate.
            var photo = blankPhoto()
            drawBoxes(&photo)
            let b = t1Boxes()[2]
            fillRect(&photo, rect(b.origin.x + 2 - 0.25, b.origin.y + 8, 0.5, 6), INK)
            let e = measureBoxEdges(photo, H, boxCount: 5)
            for edge in Side.allCases { expectNear(offsets(e, edge), 0) }
        }

        @Test("un trazo largo a 2 mm adentro de un borde hace dos pares con un trazo en común: esos bordes, null, nunca el trazo")
        func longStrokeMakesAmbiguousPairs() {
            // 18 mm long: it crosses the span like an edge. (edge of 2, edge of 3) and (edge of 3, stroke) are pairs.
            var photo = blankPhoto()
            drawBoxes(&photo)
            let b = t1Boxes()[2]
            fillRect(&photo, rect(b.origin.x + 2 - 0.25, b.origin.y + 2, 0.5, 18), INK)
            let e = measureBoxEdges(photo, H, boxCount: 5)
            #expect(e.boxes[1].right == nil)
            #expect(e.boxes[2].left == nil)
            // The other eight vertical edges are measured.
            let others = e.boxes.enumerated().flatMap { k, x in (k == 2 ? [] : [x.left]) + (k == 1 ? [] : [x.right]) }
            #expect(others.count == 8)
            expectNear(others, 0)
        }

        @Test("una sombra sobre la mitad de abajo de la fila: los bordes verticales se siguen midiendo, a no más de 0,15 mm")
        func shadowOverTheLowerHalf() {
            // From the middle of the box height down, the photo is at 40 % of its brightness. In the shadow the stroke stands
            // out about 38 levels from the paper, and outside it about 94: in levels, the lower bands do not reach 60 % of the
            // mean; relative to the paper, it stands out the same in both.
            var photo = blankPhoto()
            drawBoxes(&photo)
            let b = t1Boxes()[0]
            for y in Int(jsRound((b.origin.y + b.size.height / 2) * PX))..<photo.height {
                for x in 0..<photo.width {
                    let o = (y * photo.width + x) * 4
                    for c in 0..<3 { photo.data[o + c] = clampedByte(jsRound(Double(photo.data[o + c]) * 0.4)) }
                }
            }
            let e = measureBoxEdges(photo, H, boxCount: 5)
            for edge in [Side.left, .right] {
                for v in offsets(e, edge) {
                    #expect(v != nil)
                    #expect(abs(v ?? .infinity) <= 0.15)
                }
            }
        }

        // --- cropBorderIntrusion: synthetic 29 x 19 mm crops (a T1 box minus cropInset per side), 10 px per mm. ---

        @Test("cropBorderIntrusion: un recorte limpio no tiene borde en ningún lado") func cleanCrop() {
            #expect(cropBorderIntrusion(blankBuffer(CROP_W, CROP_H)) == NO_INTRUSION)
        }

        @Test("cropBorderIntrusion: un borde gris de 0,4 mm adentro, del lado %s, marca solo ese lado", arguments: [
            (Side.left, rect(0.8 - half, -1, STROKE_MM, CROP_H + 2)),
            (Side.right, rect(CROP_W - 0.5 - half, -1, STROKE_MM, CROP_H + 2)),
            (Side.top, rect(-1, 1.2 - half, CROP_W + 2, STROKE_MM)),
            (Side.bottom, rect(-1, CROP_H - 0.1 - half, CROP_W + 2, STROKE_MM)),
        ])
        func greyBorderInside(side: Side, border: CGRect) {
            var crop = blankBuffer(CROP_W, CROP_H)
            fillRect(&crop, border, BOX_GRAY)
            #expect(cropBorderIntrusion(crop) == intrusion(side))
        }

        @Test("cropBorderIntrusion: un borde que entra inclinado, como con la homografía torcida") func tiltedBorderEnters() {
            var crop = blankBuffer(CROP_W, CROP_H)
            tiltedBorder(&crop, vertical: true, CROP_W - 0.7, 5) // from 1.5 to -0.1 mm off the right side
            tiltedBorder(&crop, vertical: false, 0.8, -2)
            #expect(cropBorderIntrusion(crop) == CropIntrusion(left: false, right: true, top: true, bottom: false))
        }

        @Test("cropBorderIntrusion: un borde fuera de los 1,5 mm interiores no cuenta") func borderOutsideTheBand() {
            var crop = blankBuffer(CROP_W, CROP_H)
            fillRect(&crop, rect(2.5 - half, -1, STROKE_MM, CROP_H + 2), BOX_GRAY)
            fillRect(&crop, rect(-1, CROP_H - 1.8 - half, CROP_W + 2, STROKE_MM), BOX_GRAY) // 1.8 mm from the bottom
            #expect(cropBorderIntrusion(crop) == NO_INTRUSION)
        }

        @Test("cropBorderIntrusion: la escritura que toca los lados no es un borde") func writingTouchingTheSides() {
            var crop = blankBuffer(CROP_W, CROP_H)
            fillRect(&crop, rect(0, 9, 6, 0.6), INK) // crosses the left side
            fillRect(&crop, rect(0.3, 2, 0.6, 12), INK) // runs 12 mm along the left side: less than 70 %
            fillRect(&crop, rect(15, 0, 0.6, 7), INK) // comes down from the top side
            fillRect(&crop, rect(4, CROP_H - 0.8, 18, 0.6), INK) // 18 of 29 mm along the bottom: less than 70 %
            fillRect(&crop, rect(CROP_W - 3, 5, 3, 0.6), INK) // touches the right side
            #expect(cropBorderIntrusion(crop) == NO_INTRUSION)
        }

        @Test("cropBorderIntrusion: una sombra suave sobre un lado no es un borde") func softShadowOnASide() {
            var crop = blankBuffer(CROP_W, CROP_H)
            // Up to 60 levels darker at the left side, fading over 8 mm.
            for y in 0..<crop.height {
                for x in 0..<crop.width {
                    let k = max(0, 1 - Double(x) / (8 * PX)) * 60
                    let o = (y * crop.width + x) * 4
                    for c in 0..<3 { crop.data[o + c] = clampedByte(Double(crop.data[o + c]) - k) }
                }
            }
            #expect(cropBorderIntrusion(crop) == NO_INTRUSION)
        }
    }
}

// MARK: - refine.test.ts
// The synthetic slip of boxEdges (boxes with the real printed stroke, 10 px per mm), with writing inside each box to
// compare the crops, and the matchSlip homography with QR A detected turned, as in the E6 photos and the review probes.

/// The slip at 10 px per mm with MARGIN_MM of background around it: with QR A turned 6°, the view falls near the edge.
private let MARGIN_MM = 10.0
private let TRUTH: [Double] = [PX, 0, MARGIN_MM * PX, 0, PX, MARGIN_MM * PX, 0, 0, 1]

/// Writing away from the edges: a short vertical stroke (it does not cross the span measureBoxEdges averages) and a
/// horizontal one in the middle of the height (outside the search of the top and bottom edges).
private func drawWriting(_ buf: inout PixelBuffer) {
    for b in t1Boxes() {
        let x = Double(b.origin.x) + MARGIN_MM
        let y = Double(b.origin.y) + MARGIN_MM
        fillRect(&buf, rect(x + 9, y + 7, 0.6, 8), INK)
        fillRect(&buf, rect(x + 13, y + 10.7, 10, 0.6), INK)
        fillRect(&buf, rect(x + 23, y + 8, 0.5, 6), INK)
    }
}

private func slipPhoto(omit: @escaping (Int, Side) -> Bool = { _, _ in false }, skip: [Int] = []) -> PixelBuffer {
    var photo = blankBuffer(Double(layout.slipSize.width) + 2 * MARGIN_MM, Double(layout.slipSize.height) + 2 * MARGIN_MM)
    drawBoxes(&photo, dx: MARGIN_MM, dy: MARGIN_MM, skip: skip, omit: omit)
    drawWriting(&photo)
    return photo
}

private struct NotRectified: Error { let reason: RectifyFailure }

private func rectified(_ photo: PixelBuffer, _ detections: [QrDetection], _ refine: Bool) throws -> RectifiedSlip {
    try rectifyFromDetections(photo, detections: detections, boxCount: 5, refine: refine).mapError { NotRectified(reason: $0) }.get()
}

private func qrFit(_ detections: [QrDetection]) throws -> SlipMatch {
    try matchSlip(layout: layout, detections: detections).get()
}

/// Mean absolute difference, in levels from 0 to 255, between the crops of two rectified slips (RGB), over the common
/// part from the top-left corner. A per-box crop measures what the measured box does (see perBoxCropRect): with the
/// refined homography, up to one pixel more or less than the layout's.
private func meanAbsDiff(_ a: [PixelBuffer], _ b: [PixelBuffer], sourceLocation: SourceLocation = #_sourceLocation) -> Double {
    var sum = 0.0
    var n = 0
    for (k, crop) in a.enumerated() {
        let other = b[k]
        #expect(abs(crop.width - other.width) <= 1, sourceLocation: sourceLocation)
        #expect(abs(crop.height - other.height) <= 1, sourceLocation: sourceLocation)
        for y in 0..<min(crop.height, other.height) {
            for x in 0..<min(crop.width, other.width) {
                let (o, p) = ((y * crop.width + x) * 4, (y * other.width + x) * 4)
                for c in 0..<3 { sum += abs(Double(crop.data[o + c]) - Double(other.data[p + c])) }
                n += 3
            }
        }
    }
    return sum / Double(n)
}

private func intruded(_ crop: PixelBuffer) -> [Side] {
    let c = cropBorderIntrusion(crop)
    return Side.allCases.filter { side in
        switch side {
        case .left: c.left
        case .right: c.right
        case .top: c.top
        case .bottom: c.bottom
        }
    }
}

/// The photo turned 180°: pixel (i, j) goes to (width - 1 - i, height - 1 - j).
private func rotate180(_ photo: PixelBuffer) -> PixelBuffer {
    let n = photo.width * photo.height
    var data = [UInt8](repeating: 0, count: photo.data.count)
    for k in 0..<n { for c in 0..<4 { data[4 * (n - 1 - k) + c] = photo.data[4 * k + c] } }
    return PixelBuffer(width: photo.width, height: photo.height, data: data)
}

extension ImagingTests {
    @Suite("con el QR A detectado girado") struct TiltedQrATests {
        static let photo = slipPhoto()
        static let truthCrops = try! rectified(photo, tiltedDetections(TRUTH, 0), false).boxes

        @Test("%d°: en raw los bordes dan unos 3 mm o más y el recorte del casillero 1 tiene un borde", arguments: [-3.0, -6])
        func rawIsOff(deg: Double) throws {
            let raw = try rectified(Self.photo, tiltedDetections(TRUTH, deg), false)
            #expect(raw.refinement == nil)
            let edges = measureBoxEdges(Self.photo, raw.slipToImage, boxCount: 5)
            #expect(try #require(edges.maxMeasuredAbsMm) > 2.5)
            // The right edge of box 1 (-3°) or the left edge of box 2 (-6°) enters through the right side of the crop.
            #expect(intruded(raw.boxes[0]) == [.right])
            #expect(meanAbsDiff(raw.boxes, Self.truthCrops) > 4)
        }

        @Test("%d°: refinada, bordes en ±0,3 mm, sin bordes en los recortes y los recortes de la verdad", arguments: [3.0, -3, 6, -6])
        func refinedMatchesTruth(deg: Double) throws {
            let detections = tiltedDetections(TRUTH, deg)
            let slip = try rectified(Self.photo, detections, true)
            let r = try #require(refinedParts(slip.refinement))
            #expect(r.boxesUsed == [1, 2, 3, 4, 5] && r.vertices == 20 && r.rejected == 0)
            #expect(slip.slipToImage == r.slipToImage)
            #expect(slip.slipToImage != (try qrFit(detections)).slipToImage)
            #expect(r.residualMm < 0.3)

            let again = measureBoxEdges(Self.photo, slip.slipToImage, boxCount: 5)
            #expect(again.missing == 0)
            #expect(try #require(again.maxAbsMm) <= 0.3)
            for (k, crop) in slip.boxes.enumerated() { #expect(intruded(crop) == [], "casillero \(k + 1)") }
            // Each box is cropped by its edges, and none goes to review.
            #expect(slip.boxFit == Array(repeating: .box, count: 5))
            #expect(slip.cropFlags == Array(repeating: false, count: 5))
            // About 10 times less than the QR crops' (4.9 to 7.6 levels in these tests).
            let mad = meanAbsDiff(slip.boxes, Self.truthCrops)
            #expect(mad < 1)
            #expect(mad < meanAbsDiff(try rectified(Self.photo, detections, false).boxes, Self.truthCrops) / 5)
        }

        @Test("refineFromBoxEdges da la misma homografía que rectifyFromDetections con refine") func refineMatchesRectify() throws {
            let detections = tiltedDetections(TRUTH, -3)
            let qr = try qrFit(detections)
            let r = refineFromBoxEdges(Self.photo, qr.slipToImage, boxCount: 5, qrCorrespondences: qr.correspondences)
            #expect(refinedParts(r)?.slipToImage == (try rectified(Self.photo, detections, true)).slipToImage)
        }

        @Test("por defecto, rectifyFromDetections refina") func refinesByDefault() {
            let detections = tiltedDetections(TRUTH, -3)
            let r = rectifyFromDetections(Self.photo, detections: detections, boxCount: 5)
            #expect(refinedParts(try? r.get().refinement) != nil)
            #expect(r == rectifyFromDetections(Self.photo, detections: detections, boxCount: 5, refine: true))
        }

        @Test("%d°, con la foto al revés: refina igual y da los mismos recortes y la misma vista", arguments: [-3.0, 6])
        func upsideDownRefinesTheSame(deg: Double) throws {
            // TRUTH followed by turning the photo 180°.
            let photo = Self.photo
            let truthUpsideDown: [Double] = [-PX, 0, Double(photo.width) - MARGIN_MM * PX, 0, -PX, Double(photo.height) - MARGIN_MM * PX, 0, 0, 1]
            let upright = try rectified(photo, tiltedDetections(TRUTH, deg), true)
            let upsideDown = try rectified(rotate180(photo), tiltedDetections(truthUpsideDown, deg), true)
            #expect(refinedParts(upsideDown.refinement)?.vertices == 20)
            #expect(upsideDown.boxes == upright.boxes)
            #expect(upsideDown.boxesView == upright.boxesView)
        }
    }
}

extension ImagingTests {
    @Suite("out_of_frame, too_small y la escala usan la homografía de la que salen los recortes") struct FrameAndScaleTests {
        let view = try! layout.boxesViewRect(count: 5)

        /// The photo x, in pixels, of the left side of the boxes view: the smaller of its two corners.
        func viewLeftPx(_ h: [Double]) -> Double {
            Double(min(applyHomography(h, view.origin).x, applyHomography(h, CGPoint(x: view.origin.x, y: view.origin.y + view.size.height)).x))
        }

        /// The slip with the photo's left edge `leftMm` mm before the slip's; negative, the photo cuts the slip.
        func framed(_ leftMm: Double) -> (photo: PixelBuffer, truth: [Double]) {
            var photo = blankBuffer(Double(layout.slipSize.width) + leftMm + MARGIN_MM, Double(layout.slipSize.height) + 2 * MARGIN_MM)
            drawBoxes(&photo, dx: leftMm, dy: MARGIN_MM)
            return (photo, [PX, 0, leftMm * PX, 0, PX, MARGIN_MM * PX, 0, 0, 1])
        }

        @Test("6°, la foto empieza 1 mm antes que la tira: la de los QR saca la vista de la foto, la refinada no; se endereza")
        func refinedBringsTheViewIn() throws {
            let (photo, truth) = framed(1)
            let detections = tiltedDetections(truth, 6)
            #expect(viewLeftPx(try qrFit(detections).slipToImage) < 0)
            #expect(failureOf(rectifyFromDetections(photo, detections: detections, boxCount: 5, refine: false)) == .outOfFrame)
            let slip = try rectified(photo, detections, true)
            #expect(refinedParts(slip.refinement) != nil)
            #expect(viewLeftPx(slip.slipToImage) > 0)
        }

        @Test("-6°, la foto corta 6,5 mm de la tira: la de los QR deja la vista adentro, la refinada no; out_of_frame")
        func refinedTakesTheViewOut() throws {
            let (photo, truth) = framed(-6.5)
            let detections = tiltedDetections(truth, -6)
            let qr = try qrFit(detections)
            #expect(viewLeftPx(qr.slipToImage) > 0)
            #expect(failureOf(rectifyFromDetections(photo, detections: detections, boxCount: 5, refine: false)) == nil)
            let refinement = try #require(refinedParts(refineFromBoxEdges(photo, qr.slipToImage, boxCount: 5, qrCorrespondences: qr.correspondences)))
            #expect(viewLeftPx(refinement.slipToImage) < 0)
            #expect(failureOf(rectifyFromDetections(photo, detections: detections, boxCount: 5)) == .outOfFrame)
        }

        @Test("la escala informada, la que mira too_small, es la de la homografía refinada") func reportedScaleIsTheRefinedOne() throws {
            let detections = tiltedDetections(TRUTH, -6)
            let slip = try rectified(slipPhoto(), detections, true)
            #expect(refinedParts(slip.refinement) != nil)
            #expect(slip.scalePxPerMm == photoScaleAt(slip.slipToImage, view))
            // The truth is 10 px per mm: the QR one gives about 9.64 and the refined one about 9.98.
            #expect(abs(slip.scalePxPerMm - photoScaleAt(try qrFit(detections).slipToImage, view)) >= 0.05)
        }
    }
}

extension ImagingTests {
    @Suite("si no hay vértices suficientes, no refina y deja la homografía de los QR") struct NotEnoughVerticesTests {
        /// The refinement is not done, with its reason, and the crops come from the matchSlip homography: by their edges the
        /// boxes `boxFit` says, and the rest equal to those of `refine: false`. All go to review.
        func expectNotRefined(
            _ photo: PixelBuffer, _ reason: RefineFailure, _ vertices: Int, _ boxesUsed: [Int], _ boxFit: [BoxFit],
            sourceLocation: SourceLocation = #_sourceLocation
        ) throws {
            let detections = tiltedDetections(TRUTH, -3)
            let qr = try qrFit(detections)
            let direct = refineFromBoxEdges(photo, qr.slipToImage, boxCount: 5, qrCorrespondences: qr.correspondences)
            #expect(direct == .notRefined(reason: reason, pass: 1, vertices: vertices, boxesUsed: boxesUsed), sourceLocation: sourceLocation)
            let slip = try rectified(photo, detections, true)
            #expect(slip.refinement == direct, sourceLocation: sourceLocation)
            #expect(slip.slipToImage == qr.slipToImage, sourceLocation: sourceLocation)
            #expect(slip.boxFit == boxFit, sourceLocation: sourceLocation)
            let raw = try rectified(photo, detections, false).boxes
            for (k, crop) in slip.boxes.enumerated() {
                if boxFit[k] == .slip { #expect(crop == raw[k], "casillero \(k + 1)", sourceLocation: sourceLocation) }
                else { #expect(crop != raw[k], "casillero \(k + 1)", sourceLocation: sourceLocation) }
            }
            #expect(slip.cropFlags == Array(repeating: true, count: 5), sourceLocation: sourceLocation)
        }

        @Test("6 vértices (solo el superior de los casilleros 1, 3 y 5, sin inferiores): menos de 8") func sixVertices() throws {
            let photo = slipPhoto(omit: { k, side in side == .bottom || (side == .top && k % 2 == 1) })
            // No box has its four edges.
            try expectNotRefined(photo, .tooFewVertices, 6, [1, 3, 5], Array(repeating: .slip, count: 5))
        }

        // The vertical edges are drawn in every box: with only two gaps, measureBoxEdges does not confirm the line.
        func horizontalOnly(_ boxes: [Int]) -> (Int, Side) -> Bool {
            { k, side in (side == .top || side == .bottom) && !boxes.contains(k) }
        }
        // With the homography of QR A turned -3°, boxes 1, 2 and 3 look 1.09, 0.85 and 0.63 mm wider: more than
        // BOX_SIZE_TOL_MM, they are not cropped by their edges. Boxes 4 and 5 (0.40 and 0.19 mm) are, if they have all four.

        @Test("sin vértices en los casilleros 1 y 2 (superior e inferior solo en el 3, el 4 y el 5)") func noFirstBoxes() throws {
            try expectNotRefined(slipPhoto(omit: horizontalOnly([2, 3, 4])), .noFirstBoxes, 12, [3, 4, 5], [.slip, .slip, .slip, .box, .box])
        }

        @Test("sin vértices en los casilleros 4 y 5 (superior e inferior solo en el 1, el 2 y el 3)") func noLastBoxes() throws {
            try expectNotRefined(slipPhoto(omit: horizontalOnly([0, 1, 2])), .noLastBoxes, 12, [1, 2, 3], Array(repeating: .slip, count: 5))
        }

        @Test("8 vértices en 2 casilleros (superior e inferior solo en el 1 y el 5): menos de 3 casilleros") func tooFewBoxes() throws {
            let photo = slipPhoto(omit: horizontalOnly([0, 4]))
            try expectNotRefined(photo, .tooFewBoxes, 8, [1, 5], [.slip, .slip, .slip, .slip, .box])
        }
    }
}

extension ImagingTests {
    @Suite("refine") struct RefineTests {
        @Test("con el izquierdo del casillero 1 y el superior del 3 sin trazo, refina con los 16 vértices que quedan")
        func refinesWithSixteenVertices() throws {
            let photo = slipPhoto(omit: { k, side in (k == 0 && side == .left) || (k == 2 && side == .top) })
            let detections = tiltedDetections(TRUTH, -3)
            let raw = measureBoxEdges(photo, try qrFit(detections).slipToImage, boxCount: 5)
            #expect(raw.boxes[0].left == nil && raw.boxes[2].top == nil)
            #expect(raw.missing == 2)

            let slip = try rectified(photo, detections, true)
            let r = try #require(refinedParts(slip.refinement))
            #expect(r.vertices == 16 && r.rejected == 0 && r.boxesUsed == [1, 2, 3, 4, 5])
            let again = measureBoxEdges(photo, slip.slipToImage, boxCount: 5)
            #expect(again.missing == 2)
            #expect(try #require(again.maxMeasuredAbsMm) <= 0.3)
            for (k, crop) in slip.boxes.enumerated() { #expect(intruded(crop) == [], "casillero \(k + 1)") }
        }

        @Test("escritura pegada al borde izquierdo y al superior del casillero 3 los corre 0,5 mm: rechaza esos vértices")
        func rejectsShiftedVertices() throws {
            var photo = slipPhoto()
            let b = t1Boxes()[2]
            let (x, y) = (Double(b.origin.x) + MARGIN_MM, Double(b.origin.y) + MARGIN_MM)
            fillRect(&photo, rect(x + 0.2, y + 2, 0.6, 18), INK)
            fillRect(&photo, rect(x + 2, y + 0.2, 26, 0.6), INK)
            let truthEdges = measureBoxEdges(photo, TRUTH, boxCount: 5)
            #expect(abs(try #require(truthEdges.boxes[2].left) - 0.5) < 0.05)
            #expect(abs(try #require(truthEdges.boxes[2].top) - 0.5) < 0.05)

            let slip = try rectified(photo, tiltedDetections(TRUTH, -3), true)
            let r = try #require(refinedParts(slip.refinement))
            // The three vertices with a shifted edge: top left, top right and bottom left.
            #expect([r.vertices, r.rejected] == [17, 3] as [Int])
            let again = measureBoxEdges(photo, slip.slipToImage, boxCount: 5)
            for (k, box) in again.boxes.enumerated() {
                for side in Side.allCases {
                    if k == 2 && (side == .left || side == .top) { continue } // the writing still shifts them
                    // `Math.abs(box[side]!)` in the original: a null edge counts as 0.
                    #expect(abs(value(box, side) ?? 0) <= 0.3, "casillero \(k + 1) \(side)")
                }
            }
            for (k, crop) in slip.boxes.enumerated() { #expect(intruded(crop) == [], "casillero \(k + 1)") }
        }
    }
}

// MARK: - boxFit.test.ts

extension ImagingTests {
    @Suite("boxFit") struct BoxFitTests {
        // Box 3 of T1: x 76, y 69, 32 x 22 mm.
        let box = t1Boxes()[2]
        let inset = layout.cropInset
        let zero = BoxEdgeOffsets(left: 0, right: 0, top: 0, bottom: 0)

        @Test("los cuatro bordes en 0: el casillero achicado 1,5 mm por lado") func allEdgesAtZero() {
            #expect(perBoxCropRect(box, zero, insetMm: inset) == rect(77.5, 70.5, 29, 19))
        }

        @Test("left y right corridos +0,8 mm: el rectángulo corrido 0,8 mm a la derecha, del mismo tamaño") func shiftedRight() {
            var e = zero
            e.left = 0.8
            e.right = 0.8
            #expect(perBoxCropRect(box, e, insetMm: inset) == rect(78.3, 70.5, 29, 19))
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: -0.5, right: -0.5, top: 1.2, bottom: 1.2), insetMm: inset) == rect(77, 71.7, 29, 19))
        }

        @Test("el borde %s sin medir: null", arguments: Side.allCases) func unmeasuredEdge(edge: Side) {
            var e = zero
            switch edge {
            case .left: e.left = nil
            case .right: e.right = nil
            case .top: e.top = nil
            case .bottom: e.bottom = nil
            }
            #expect(perBoxCropRect(box, e, insetMm: inset) == nil)
        }

        @Test("el casillero medido 1 mm más ancho o más alto que el diseño: null; hasta BOX_SIZE_TOL_MM, se acepta") func sizeTolerance() {
            #expect(boxSizeTolMm == 0.6)
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0, right: 1, top: 0, bottom: 0), insetMm: inset) == nil)
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0, right: 0, top: -0.5, bottom: 0.5), insetMm: inset) == nil)
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0.4, right: -0.4, top: 0, bottom: 0), insetMm: inset) == nil) // 0.8 mm narrower
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0, right: 0.6, top: 0, bottom: 0), insetMm: inset) == rect(77.5, 70.5, 29.6, 19))
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0, right: 0, top: 0.6, bottom: 0), insetMm: inset) == rect(77.5, 71.1, 29, 18.4))
        }

        @Test("cada valor del rectángulo se redondea a 0,1 mm, un píxel a PX_PER_MM") func roundsToATenthOfAMm() {
            // x' = 76.04 and w' = 32.09: 77.54 → 77.5 and 29.09 → 29.1. y' = 68.96 and h' = 22.07: 70.46 → 70.5 and 19.07 → 19.1.
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0.04, right: 0.13, top: -0.04, bottom: 0.03), insetMm: inset) == rect(77.5, 70.5, 29.1, 19.1))
            // With another inset: 76.26 + 2 = 78.26 → 78.3; 31.98 - 4 = 27.98 → 28.
            #expect(perBoxCropRect(box, BoxEdgeOffsets(left: 0.26, right: 0.24, top: 0, bottom: 0), insetMm: 2) == rect(78.3, 71, 28, 18))
        }
    }
}

// MARK: - montage.test.ts

extension ImagingTests {
    @Suite("montage") struct MontageTests {
        @Test("ordena los casilleros y deja separación blanca") func ordersAndLeavesWhiteGaps() {
            let m = composeMontage([solid(10, 8, [255, 0, 0]), solid(10, 8, [0, 255, 0])], order: [1, 0], gapPx: 4)
            #expect([m.width, m.height] == [24, 8] as [Int])
            #expect(pixelAt(m, 2, 2) == [0, 255, 0, 255])
            #expect(pixelAt(m, 11, 2) == [255, 255, 255, 255])
            #expect(pixelAt(m, 16, 2) == [255, 0, 0, 255])
        }

        @Test("centra en vertical los casilleros más bajos") func centresShorterBoxes() {
            let m = composeMontage([solid(10, 8, [255, 0, 0]), solid(10, 4, [0, 255, 0])], order: [0, 1], gapPx: 4)
            #expect([m.width, m.height] == [24, 8] as [Int])
            #expect(pixelAt(m, 16, 0) == [255, 255, 255, 255])
            #expect(pixelAt(m, 16, 7) == [255, 255, 255, 255])
            #expect(pixelAt(m, 16, 3) == [0, 255, 0, 255])
        }

        @Test("sin gapPx deja 20 px de separación") func defaultGap() {
            let m = composeMontage([solid(10, 8, [255, 0, 0]), solid(10, 8, [0, 255, 0])], order: [0, 1])
            #expect([m.width, m.height] == [40, 8] as [Int])
        }
    }
}

// MARK: - rectifySlip.test.ts

private func dets(_ h: [Double], seatB: Int = 17) -> [QrDetection] {
    [
        QrDetection(text: "T1:TEST0001:17:A", corners: layout.qrCorners(.a).map { applyHomography(h, $0) }),
        QrDetection(text: "T1:TEST0001:\(seatB):B", corners: layout.qrCorners(.b).map { applyHomography(h, $0) }),
    ]
}

// The upright slip and the same slip turned 180° in the 1400 x 760 photo of paintSlip: pixel (i, j) of one is
// (1399 - i, 759 - j) of the other.
private let UPRIGHT: [Double] = [6, 0, 50, 0, 6, 70, 0, 0, 1]
private let UPSIDE_DOWN: [Double] = [-6, 0, 1350, 0, -6, 690, 0, 0, 1]
// paintSlip paints box i (from 0) as (40i + 40, 0, 0).
private let BOX_COLOURS = [40, 80, 120, 160, 200].map { [$0, 0, 0, 255] }

private func slipOf(_ r: Result<RectifiedSlip, RectifyFailure>) throws -> RectifiedSlip {
    try r.mapError { NotRectified(reason: $0) }.get()
}

/// The RGBA colour of a single-colour buffer, or nil if it has more than one.
private func uniformColour(_ buf: PixelBuffer) -> [Int]? {
    let first = pixelAt(buf, 0, 0)
    for o in stride(from: 4, to: buf.data.count, by: 4) {
        for c in 0..<4 where Int(buf.data[o + c]) != first[c] { return nil }
    }
    return first
}

/// The exact detections of the slip photographed with H: matchSlip gives H.
private let EXACT = tiltedDetections(H, 0)
private let BOX_3 = t1Boxes()[2]

/// Hand-made measured edges: cropBoxes only looks at `boxes`.
private func edgesOf(_ boxes: [BoxEdgeOffsets]) -> BoxEdges {
    BoxEdges(boxes: boxes, maxAbsMm: nil, maxMeasuredAbsMm: nil, missing: 0)
}

/// The whole slip at 10 px per mm (with H, a slip mm is 10 photo pixels), with a different colour in each pixel: a
/// shifted crop does not match another.
private func texturedPhoto() -> PixelBuffer {
    var photo = blankPhoto()
    for y in 0..<photo.height {
        for x in 0..<photo.width {
            let o = (y * photo.width + x) * 4
            photo.data[o] = UInt8(x & 255)
            photo.data[o + 1] = UInt8(y & 255)
            photo.data[o + 2] = UInt8(((x >> 8) << 4) | (y >> 8))
            photo.data[o + 3] = 255
        }
    }
    return photo
}

extension ImagingTests {
    @Suite("rectifySlip") struct RectifySlipTests {
        @Test("devuelve identidad, casilleros y vista") func returnsIdentityBoxesAndView() throws {
            let h: [Double] = [6, 0, 50, 0, 6, 70, 0, 0, 1]
            let slip = try slipOf(rectifyFromDetections(paintSlip(h), detections: dets(h), boxCount: 5))
            #expect(slip.ticketId == "TEST0001" && slip.seat == 17 && slip.boxes.count == 5)
            #expect([slip.boxesView.width, slip.boxesView.height] == [1720, 300] as [Int])
        }

        @Test("informa el residuo y la escala de la foto") func reportsResidualAndScale() throws {
            let h: [Double] = [6, 0, 50, 0, 6, 70, 0, 0, 1]
            let slip = try slipOf(rectifyFromDetections(paintSlip(h), detections: dets(h), boxCount: 5))
            #expect(abs(slip.residualPx) < 0.5e-6)
            #expect(abs(slip.scalePxPerMm - 6) < 0.0005)
        }

        @Test("con { refine: false } devuelve la matriz de matchSlip y no refina") func rawReturnsTheMatchSlipMatrix() throws {
            let h: [Double] = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1]
            let detections = dets(h)
            let slip = try slipOf(rectifyFromDetections(paintSlip(h), detections: detections, boxCount: 5, refine: false))
            let m = try matchSlip(layout: layout, detections: detections).get()
            #expect(slip.slipToImage == m.slipToImage)
            #expect(slip.slipToImage.enumerated().map { abs($0.element - h[$0.offset]) < 1e-6 } == Array(repeating: true, count: 9))
            #expect(slip.refinement == nil)
        }

        @Test("por defecto intenta refinar; sin trazo impreso que medir, deja la matriz de matchSlip") func triesToRefineByDefault() throws {
            // paintSlip paints the boxes filled, without the grey outline of slipSvg: there are no edges to measure.
            let h: [Double] = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1]
            let detections = dets(h)
            let slip = try slipOf(rectifyFromDetections(paintSlip(h), detections: detections, boxCount: 5))
            let m = try matchSlip(layout: layout, detections: detections).get()
            #expect(slip.refinement == .notRefined(reason: .tooFewVertices, pass: 1, vertices: 0, boxesUsed: []))
            #expect(slip.slipToImage == m.slipToImage)
        }

        @Test("rechaza una foto tomada de muy lejos") func rejectsAFarPhoto() {
            let h: [Double] = [3, 0, 50, 0, 3, 70, 0, 0, 1]
            #expect(failureOf(rectifyFromDetections(paintSlip(h), detections: dets(h), boxCount: 5)) == .tooSmall)
        }

        @Test("propaga el motivo cuando hay dos tiras") func propagatesTwoSlips() {
            let h: [Double] = [6, 0, 50, 0, 6, 70, 0, 0, 1]
            #expect(failureOf(rectifyFromDetections(paintSlip(h), detections: dets(h, seatB: 18), boxCount: 5)) == .multipleSlips)
        }

        @Test("rechaza una tira que se sale de la foto") func rejectsASlipOutOfFrame() {
            let h: [Double] = [6, 0, -100, 0, 6, 70, 0, 0, 1]
            #expect(failureOf(rectifyFromDetections(paintSlip(h), detections: dets(h), boxCount: 5)) == .outOfFrame)
        }

        /// `describe.each` over `{}` (nil: the default) and `{ refine: false }`.
        private func rectify(_ h: [Double], _ refine: Bool?) -> Result<RectifiedSlip, RectifyFailure> {
            if let refine { return rectifyFromDetections(paintSlip(h), detections: dets(h), boxCount: 5, refine: refine) }
            return rectifyFromDetections(paintSlip(h), detections: dets(h), boxCount: 5)
        }

        @Test("recortes de casillero, %s: miden 290 x 190, van en orden y cada uno es del color de su casillero de borde a borde",
              arguments: [nil, false] as [Bool?])
        func cropsAreInOrderAndUniform(refine: Bool?) throws {
            let slip = try slipOf(rectify(UPRIGHT, refine))
            // 32 x 22 mm minus cropInset (1.5 mm) per side, at 10 px per mm.
            #expect(slip.boxes.map { [$0.width, $0.height] } == Array(repeating: [290, 190], count: 5))
            #expect(slip.boxes.map { pixelAt($0, 145, 95) } == BOX_COLOURS)
            #expect(slip.boxes.map(uniformColour) == BOX_COLOURS)
        }

        @Test("recortes de casillero, %s: la foto al revés da los mismos recortes y la misma vista", arguments: [nil, false] as [Bool?])
        func upsideDownGivesTheSameCrops(refine: Bool?) throws {
            let upright = try slipOf(rectify(UPRIGHT, refine))
            let upsideDown = try slipOf(rectify(UPSIDE_DOWN, refine))
            #expect(upsideDown.ticketId == upright.ticketId && upsideDown.seat == upright.seat)
            #expect(upsideDown.boxes == upright.boxes)
            #expect(upsideDown.boxesView == upright.boxesView)
        }

        // --- Per-box fit, crop check and reversed view. ---

        @Test("en la tira sintética exacta: refina, boxFit todo box, recortes de 290 x 190 y cropFlags todo false") func exactSyntheticSlip() throws {
            var photo = blankPhoto()
            drawBoxes(&photo)
            let slip = try slipOf(rectifyFromDetections(photo, detections: EXACT, boxCount: 5))
            #expect(refinedParts(slip.refinement) != nil)
            #expect(slip.boxFit == Array(repeating: .box, count: 5))
            #expect(slip.boxes.map { [$0.width, $0.height] } == Array(repeating: [290, 190], count: 5))
            #expect(slip.cropFlags == Array(repeating: false, count: 5))
        }

        @Test("cropFlags marca solo el recorte que tiene un borde impreso adentro") func cropFlagsMarksOnlyTheIntrudedCrop() throws {
            // A grey line like the printed stroke, 1.2 mm inside the left side of box 2's crop: 2.7 mm from the edge, it does
            // not pair with it (2 ± 0.4 mm), so the edges are still measured.
            var photo = blankPhoto()
            drawBoxes(&photo)
            let b = t1Boxes()[1]
            fillRect(&photo, rect(b.origin.x + layout.cropInset + 1.2 - 0.2, b.origin.y, 0.4, b.size.height), BOX_GRAY)
            let slip = try slipOf(rectifyFromDetections(photo, detections: EXACT, boxCount: 5))
            #expect(refinedParts(slip.refinement) != nil)
            #expect(slip.boxFit == Array(repeating: .box, count: 5))
            #expect(slip.cropFlags == [false, true, false, false, false])
        }

        @Test("cropBoxes: el casillero 3 con left y right en +0,8 mm sale 8 píxeles más a la derecha, con boxFit box") func cropBoxesShiftsBoxThree() {
            let photo = texturedPhoto()
            let zero = BoxEdgeOffsets(left: 0, right: 0, top: 0, bottom: 0)
            let base = cropBoxes(photo, H, boxCount: 5, edges: edgesOf(Array(repeating: zero, count: 5)))
            let moved = BoxEdgeOffsets(left: 0.8, right: 0.8, top: 0, bottom: 0)
            let shifted = cropBoxes(photo, H, boxCount: 5, edges: edgesOf((0..<5).map { $0 == 2 ? moved : zero }))
            #expect(base.boxFit == Array(repeating: .box, count: 5))
            #expect(shifted.boxFit == Array(repeating: .box, count: 5))
            let (b, s) = (base.boxes[2], shifted.boxes[2])
            #expect([s.width, s.height] == [290, 190] as [Int])
            // The unshifted crop starts at photo pixel (775, 705); the shifted one, 8 pixels further right.
            #expect(pixelAt(b, 0, 0) == pixelAt(photo, 775, 705))
            #expect(pixelAt(s, 0, 0) == pixelAt(photo, 783, 705))
            for (x, y) in [(0, 0), (100, 50), (281, 189)] { #expect(pixelAt(s, x, y) == pixelAt(b, x + 8, y)) }
            // The other boxes do not change.
            for k in [0, 1, 3, 4] { #expect(shifted.boxes[k] == base.boxes[k]) }
        }

        @Test("cropBoxes: con un borde del casillero 3 sin medir, su recorte sale de la matriz y boxFit es slip") func cropBoxesFallsBackToTheSlip() {
            let photo = texturedPhoto()
            let off = BoxEdgeOffsets(left: 0.8, right: 0.8, top: 0, bottom: 0)
            var unmeasured = off
            unmeasured.top = nil
            let r = cropBoxes(photo, H, boxCount: 5, edges: edgesOf((0..<5).map { $0 == 2 ? unmeasured : off }))
            #expect(r.boxFit == [.box, .box, .slip, .box, .box])
            #expect(r.boxes[2] == warpRegion(photo, H, inset(BOX_3, layout.cropInset), pxPerMm: pxPerMm))
            #expect(pixelAt(r.boxes[2], 0, 0) == pixelAt(photo, 775, 705))
        }

        @Test("una foto sin casilleros impresos no se refina: boxFit todo slip y cropFlags todo true") func noPrintedBoxes() throws {
            let slip = try slipOf(rectifyFromDetections(blankPhoto(), detections: EXACT, boxCount: 5))
            guard case .notRefined(let reason, _, _, _)? = slip.refinement else {
                Issue.record("refinement: \(String(describing: slip.refinement))")
                return
            }
            #expect(reason == .tooFewVertices)
            #expect(slip.boxFit == Array(repeating: .slip, count: 5))
            #expect(slip.cropFlags == Array(repeating: true, count: 5))
        }

        @Test("con { refine: false } no se miden los bordes: boxFit todo slip y cropFlags todo true") func rawDoesNotMeasure() throws {
            var photo = blankPhoto()
            drawBoxes(&photo)
            let slip = try slipOf(rectifyFromDetections(photo, detections: EXACT, boxCount: 5, refine: false))
            #expect(slip.refinement == nil)
            #expect(slip.boxFit == Array(repeating: .slip, count: 5))
            #expect(slip.cropFlags == Array(repeating: true, count: 5))
        }

        @Test("boxesViewReversed tiene los recortes en orden inverso") func reversedViewHasTheCropsReversed() throws {
            let slip = try slipOf(rectifyFromDetections(paintSlip(UPRIGHT), detections: dets(UPRIGHT), boxCount: 5))
            #expect(slip.boxesViewReversed == composeMontage(slip.boxes, order: [4, 3, 2, 1, 0]))
            // Box 5 first and then box 4: 290 px crops with 20 px gaps.
            #expect(pixelAt(slip.boxesViewReversed, 145, 95) == BOX_COLOURS[4])
            #expect(pixelAt(slip.boxesViewReversed, 290 + 20 + 145, 95) == BOX_COLOURS[3])
            let three = try slipOf(rectifyFromDetections(paintSlip(UPRIGHT), detections: dets(UPRIGHT), boxCount: 3))
            #expect(three.boxesViewReversed == composeMontage(three.boxes, order: [2, 1, 0]))
        }

        // The web test also checks that `rectifySlip` (QR detection + rectification) rejects the count before detecting;
        // TizaCore has no detector (Vision detects the QR codes in the app), so only `rectifyFromDetections` is checked.
        // macOS only: exit tests are unavailable on iOS, where this declaration would not compile.
        #if os(macOS)
        @Test("boxCount %d lanza RangeError antes de mirar los QR") func boxCountIsCheckedBeforeTheQrCodes() async {
            // Without QR codes matchSlip would answer no_qr: trapping shows that boxCount is checked first.
            await #expect(processExitsWith: .failure) {
                _ = rectifyFromDetections(PixelBuffer(width: 1, height: 1, data: [0, 0, 0, 0]), detections: [], boxCount: 0)
            }
            await #expect(processExitsWith: .failure) {
                _ = rectifyFromDetections(PixelBuffer(width: 1, height: 1, data: [0, 0, 0, 0]), detections: [], boxCount: 6)
            }
        }
        #endif
    }
}

// MARK: - PixelBuffer and CGImage

extension ImagingTests {
    @Test func pixelBufferRoundTripsThroughCGImage() throws {
        var buf = solid(37, 23, [0, 0, 0])
        for k in 0..<(buf.width * buf.height) {
            buf.data[4 * k] = UInt8(k % 256)
            buf.data[4 * k + 1] = UInt8((k * 7) % 256)
            buf.data[4 * k + 2] = UInt8((k * 13) % 256)
        }
        let image = try #require(buf.cgImage())
        #expect(image.width == 37 && image.height == 23)
        // Same colour space both ways: no conversion, row 0 stays on top.
        #expect(PixelBuffer(cgImage: image) == buf)
    }
}

// MARK: - matchSlip correspondences

extension ImagingTests {
    @Test func matchSlipReturnsEightCorrespondences() throws {
        let detections = tiltedDetections(UPRIGHT, 4)
        let m = try matchSlip(layout: layout, detections: detections).get()
        #expect(m.correspondences.count == 8)
        // The four corners of A and then those of B, TL TR BR BL: layout mm to detected pixels.
        #expect(m.correspondences.map(\.from) == layout.qrCorners(.a) + layout.qrCorners(.b))
        #expect(m.correspondences.map(\.to) == detections[0].corners + detections[1].corners)
    }
}
