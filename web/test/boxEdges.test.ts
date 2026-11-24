import { expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, boxRects, qrCorners, solveHomography, type Mat3, type Point, type Rect } from '@tiza/shared';
import { cropBorderIntrusion, measureBoxEdges, type BoxEdges } from '../src/imaging/boxEdges';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { BOX_GRAY, H, INK, PX, STROKE_MM, blankBuffer, blankPhoto, drawBoxes, fillRect, invert, tilted } from './slipPhoto';

const TOLERANCE_MM = 0.2;

function offsets(e: BoxEdges, edge: 'left' | 'right' | 'top' | 'bottom'): (number | null)[] {
  return e.boxes.map((b) => b[edge]);
}

function expectNear(values: (number | null)[], target: number): void {
  for (const v of values) {
    expect(v).not.toBeNull();
    expect(Math.abs(v! - target)).toBeLessThanOrEqual(TOLERANCE_MM);
  }
}

it('boxes in place: all the edges within ±0.2 mm', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const e = measureBoxEdges(photo, H, 5);
  expect(e.boxes).toHaveLength(5);
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) expectNear(offsets(e, edge), 0);
  expect(e.missing).toBe(0);
  expect(e.maxAbsMm).not.toBeNull();
  expect(e.maxAbsMm!).toBeLessThanOrEqual(TOLERANCE_MM);
});

it('boxes shifted +2 mm in x: left and right near +2, top and bottom near 0', () => {
  const photo = blankPhoto();
  drawBoxes(photo, 2, 0);
  const e = measureBoxEdges(photo, H, 5);
  expectNear(offsets(e, 'left'), 2);
  expectNear(offsets(e, 'right'), 2);
  expectNear(offsets(e, 'top'), 0);
  expectNear(offsets(e, 'bottom'), 0);
  expect(Math.abs(e.maxAbsMm! - 2)).toBeLessThanOrEqual(TOLERANCE_MM);
});

it('boxes shifted -1.5 mm in y: top and bottom near -1.5, with sign', () => {
  const photo = blankPhoto();
  drawBoxes(photo, 0, -1.5);
  const e = measureBoxEdges(photo, H, 5);
  expectNear(offsets(e, 'top'), -1.5);
  expectNear(offsets(e, 'bottom'), -1.5);
  expectNear(offsets(e, 'left'), 0);
  expectNear(offsets(e, 'right'), 0);
});

it('a dark handwritten stroke 3 mm from the left edge does not win: the edge is still measured', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  // Darker than the printed stroke and longer than the central 60 % of the edge: in the average it weighs more than the
  // edge.
  for (const i of [0, 2]) {
    const b = boxRects(LAYOUT_T1, 5)[i];
    fillRect(photo, { x: b.x + 3 - 0.3, y: b.y + 2, w: 0.6, h: b.h - 4 }, INK);
  }
  const e = measureBoxEdges(photo, H, 5);
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) expectNear(offsets(e, edge), 0);
});

it('a shift that changes along the row, with writing 1 mm from the right edge', () => {
  // As in the Mac photos: -3 mm in box 1, going down in a straight line to 0 at the right edge of box 5.
  const drift = (x: number) => (-3 * (176 - x)) / 168;
  const photo = blankPhoto();
  drawBoxes(photo, drift);
  for (const b of boxRects(LAYOUT_T1, 5)) {
    fillRect(photo, { x: b.x + b.w + drift(b.x + b.w) - 1 - 0.25, y: b.y + 5, w: 0.5, h: 12 }, INK);
  }
  const e = measureBoxEdges(photo, H, 5);
  boxRects(LAYOUT_T1, 5).forEach((b, i) => {
    expectNear([e.boxes[i].left], drift(b.x));
    expectNear([e.boxes[i].right], drift(b.x + b.w));
    expectNear([e.boxes[i].top, e.boxes[i].bottom], 0);
  });
  expect(Math.abs(e.maxAbsMm! - 3)).toBeLessThanOrEqual(TOLERANCE_MM);
});

it('a warped paper: the shift makes a curve, with writing 1 mm from the right edge', () => {
  // -0.4 mm at the ends of the row and -1 mm in the middle.
  const bow = (x: number) => 0.6 * ((x - 92) / 84) ** 2 - 1;
  const photo = blankPhoto();
  drawBoxes(photo, bow);
  for (const b of boxRects(LAYOUT_T1, 5)) {
    fillRect(photo, { x: b.x + b.w + bow(b.x + b.w) - 1 - 0.25, y: b.y + 5, w: 0.5, h: 12 }, INK);
  }
  const e = measureBoxEdges(photo, H, 5);
  boxRects(LAYOUT_T1, 5).forEach((b, i) => {
    expectNear([e.boxes[i].left], bow(b.x));
    expectNear([e.boxes[i].right], bow(b.x + b.w));
  });
});

it('without strokes: null on every edge and maxAbsMm null', () => {
  const e = measureBoxEdges(blankPhoto(), H, 5);
  expect(e.boxes).toEqual(Array.from({ length: 5 }, () => ({ left: null, right: null, top: null, bottom: null })));
  expect(e.missing).toBe(20);
  expect(e.maxAbsMm).toBeNull();
});

it('a box without strokes: null only in that box, without taking the edge of the neighbor', () => {
  const photo = blankPhoto();
  drawBoxes(photo, 0, 0, [2]);
  const e = measureBoxEdges(photo, H, 5);
  expect(e.boxes[2]).toEqual({ left: null, right: null, top: null, bottom: null });
  const others = e.boxes.filter((_, i) => i !== 2);
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) expectNear(others.map((b) => b[edge]), 0);
  expect(e.missing).toBe(4);
  expect(e.maxAbsMm).toBeNull();
});

it('measures with 3 boxes and with the homography shifted 1 mm', () => {
  // The homography takes the slip's x mm to pixel 10x + 10: what is drawn at x ends up at x - 1.
  const photo = blankPhoto();
  drawBoxes(photo);
  const shifted: Mat3 = [PX, 0, PX, 0, PX, 0, 0, 0, 1];
  const e = measureBoxEdges(photo, shifted, 3);
  expect(e.boxes).toHaveLength(3);
  expectNear(offsets(e, 'left'), -1);
  expectNear(offsets(e, 'right'), -1);
  expectNear(offsets(e, 'top'), 0);
});

// --- Wrong homographies, like those that come from a tilted detected QR (review probes, round 1). ---

const EDGES = ['left', 'right', 'top', 'bottom'] as const;
const W = LAYOUT_T1.slip.w * PX;
const HH = LAYOUT_T1.slip.h * PX;
/** The same slip photographed upside down. */
const DOWN: Mat3 = [-PX, 0, W, 0, -PX, HH, 0, 0, 1];

/** Where, in the slip straightened with `h`, the midpoint of each printed edge falls, minus its place in the design. */
function truthOffsets(h: Mat3, truth: Mat3) {
  const at = (q: Point) => {
    const r = applyHomography(invert(h), applyHomography(truth, q));
    return { dx: r.x - q.x, dy: r.y - q.y };
  };
  return boxRects(LAYOUT_T1, 5).map((b) => ({
    left: at({ x: b.x, y: b.y + b.h / 2 }).dx,
    right: at({ x: b.x + b.w, y: b.y + b.h / 2 }).dx,
    top: at({ x: b.x + b.w / 2, y: b.y }).dy,
    bottom: at({ x: b.x + b.w / 2, y: b.y + b.h }).dy,
  }));
}

/**
 * Every measured edge is no more than ±0.2 mm from the truth (never ~2 mm, the neighbor's edge), and every edge whose
 * truth falls comfortably inside the ±6 mm search (|truth| ≤ 5.5) is measured.
 */
function expectTruthOrNull(e: BoxEdges, truth: ReturnType<typeof truthOffsets>): void {
  truth.forEach((t, k) => {
    for (const edge of EDGES) {
      const m = e.boxes[k][edge];
      const where = `box ${k + 1} ${edge}: measured ${m}, truth ${t[edge].toFixed(2)}`;
      if (m !== null) expect(Math.abs(m - t[edge]), where).toBeLessThanOrEqual(TOLERANCE_MM);
      if (Math.abs(t[edge]) <= 5.5) expect(m, where).not.toBeNull();
    }
  });
}

it('uniform shifts of 4.2, 5 and -4.5 mm: they are measured, without taking the edge of the neighbor', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  for (const dx of [4.2, 5, -4.5]) {
    const h: Mat3 = [PX, 0, -dx * PX, 0, PX, 0, 0, 0, 1]; // what is drawn at x ends up at x + dx
    const e = measureBoxEdges(photo, h, 5);
    expectNear(offsets(e, 'left'), dx);
    expectNear(offsets(e, 'right'), dx);
    expectNear(offsets(e, 'top'), 0);
    expectNear(offsets(e, 'bottom'), 0);
  }
});

it('QR A tilted 6° and -7°: each edge, its truth or null; never the edge of the neighbor', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  for (const deg of [6, -7]) {
    const h = tilted(H, 'A', deg);
    expectTruthOrNull(measureBoxEdges(photo, h, 5), truthOffsets(h, H));
  }
});

it('QR B tilted 4°: the top and the bottom are fitted separately', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const h = tilted(H, 'B', 4);
  const truth = truthOffsets(h, H);
  expect(truth[0].bottom - truth[0].top).toBeGreaterThan(0.9); // the bottom of box 1 shifts ~1 mm more
  expectTruthOrNull(measureBoxEdges(photo, h, 5), truth);
});

it('photo upside down: exact and with QR A tilted 2°', () => {
  const up = blankPhoto();
  drawBoxes(up);
  const n = up.width * up.height;
  const down = { width: up.width, height: up.height, data: new Uint8ClampedArray(up.data.length) };
  for (let i = 0; i < n; i++) down.data.set(up.data.subarray(i * 4, i * 4 + 4), (n - 1 - i) * 4);
  const exact = measureBoxEdges(down, DOWN, 5);
  for (const edge of EDGES) expectNear(offsets(exact, edge), 0);
  const h = tilted(DOWN, 'A', 2);
  expectTruthOrNull(measureBoxEdges(down, h, 5), truthOffsets(h, DOWN));
});

// --- Round 2 of the review: beyond 6 mm with writing near the edges, and the cut line. ---

/** The dotted cut line under the slip (slipSvg: gray, 0.2 mm, 1 mm dashes every 2.5 mm), 8 mm from the bottom edge. */
function drawCutLine(buf: PixelBuffer): void {
  for (let x = 0; x < LAYOUT_T1.slip.w; x += 2.5) fillRect(buf, { x, y: LAYOUT_T1.slip.h - 0.1, w: 1, h: 0.2 }, BOX_GRAY);
}

/** The homography that matchSlip solves with QR A rotated `degA` and QR B rotated `degB`, and its residual in mm. */
function tiltedBoth(degA: number, degB: number): { h: Mat3; residualMm: number } {
  const rot = (q: Point, deg: number) => (p: Point) => {
    const t = (deg * Math.PI) / 180;
    const c = { x: q.x + LAYOUT_T1.qrSize / 2, y: q.y + LAYOUT_T1.qrSize / 2 };
    return { x: c.x + (p.x - c.x) * Math.cos(t) - (p.y - c.y) * Math.sin(t), y: c.y + (p.x - c.x) * Math.sin(t) + (p.y - c.y) * Math.cos(t) };
  };
  const pairs = [
    ...qrCorners(LAYOUT_T1, 'A').map((from) => ({ from, to: applyHomography(H, rot(LAYOUT_T1.qrA, degA)(from)) })),
    ...qrCorners(LAYOUT_T1, 'B').map((from) => ({ from, to: applyHomography(H, rot(LAYOUT_T1.qrB, degB)(from)) })),
  ];
  const h = solveHomography(pairs);
  let r = 0;
  for (const { from, to } of pairs) {
    const q = applyHomography(h, from);
    r = Math.max(r, Math.hypot(q.x - to.x, q.y - to.y));
  }
  return { h, residualMm: r / PX };
}

it('review probe 50: box 1 beyond 6 mm, with writing; each edge, its truth or null', () => {
  // Same generator and same draw order as probe 4 of the review (section D, writing 1.2 mm from the edges): the draws
  // of probes 0 to 49 are repeated without painting, and probe 50 is painted.
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const margin = 1.2;
  const boxes = boxRects(LAYOUT_T1, 5);
  let photo: PixelBuffer | null = null;
  let h: Mat3 | null = null;
  let degs: [number, number] = [0, 0];
  for (let t = 0; t <= 50; t++) {
    const degA = between(-6.5, 6.5);
    const degB = between(-5, 5);
    const fit = tiltedBoth(degA, degB);
    if (fit.residualMm > 1.5) continue;
    const strokes: Rect[] = [];
    for (const b of boxes) {
      const n = 4 + Math.floor(rnd() * 9);
      for (let k = 0; k < n; k++) {
        const len = between(2, 9);
        const thick = between(0.4, 0.9);
        if (rnd() < 0.5) strokes.push({ x: between(b.x + margin, b.x + b.w - margin - thick), y: between(b.y + margin, b.y + b.h - margin - len), w: thick, h: len });
        else strokes.push({ x: between(b.x + margin, b.x + b.w - margin - len), y: between(b.y + margin, b.y + b.h - margin - thick), w: len, h: thick });
      }
    }
    if (t === 50) {
      const p = blankPhoto(110);
      drawBoxes(p);
      drawCutLine(p);
      for (const r of strokes) fillRect(p, r, INK);
      photo = p;
      h = fit.h;
      degs = [degA, degB];
    }
  }
  expect(degs.map((d) => +d.toFixed(2))).toEqual([-5.68, -0.87]);
  const truth = truthOffsets(h!, H);
  expect(truth[0].left).toBeLessThan(-6); // the left edge of box 1 falls outside the search
  const e = measureBoxEdges(photo!, h!, 5);
  truth.forEach((t, k) => {
    for (const edge of EDGES) {
      const m = e.boxes[k][edge];
      if (m !== null) expect(Math.abs(m - t[edge]), `box ${k + 1} ${edge}: measured ${m}, truth ${t[edge].toFixed(2)}`).toBeLessThanOrEqual(0.25);
    }
  });
  expect(e.boxes[0].left).toBeNull();
  // What is not ambiguous is still measured: boxes 3 to 5.
  for (const k of [2, 3, 4]) for (const edge of EDGES) expect(e.boxes[k][edge], `box ${k + 1} ${edge}`).not.toBeNull();
});

it('the cut line is not taken for the bottom edge with the boxes 3 mm higher', () => {
  const photo = blankPhoto(110);
  drawBoxes(photo);
  drawCutLine(photo);
  const e = measureBoxEdges(photo, [PX, 0, 0, 0, PX, 3 * PX, 0, 0, 1], 5); // what is drawn at y ends up at y - 3
  for (const b of e.boxes) {
    // The cut line would fall at +5: ambiguous with the edge, null. Never the cut line.
    if (b.bottom !== null) expect(Math.abs(b.bottom + 3)).toBeLessThanOrEqual(TOLERANCE_MM);
  }
  expectNear(offsets(e, 'top'), -3);
  expectNear(offsets(e, 'left'), 0);
  expectNear(offsets(e, 'right'), 0);
});

it('a short stroke 2 mm inside an edge does not pair with it: the edge is still measured', () => {
  // 6 mm long: it does not cross the whole averaged stretch, so it is not an edge candidate.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[2];
  fillRect(photo, { x: b.x + 2 - 0.25, y: b.y + 8, w: 0.5, h: 6 }, INK);
  const e = measureBoxEdges(photo, H, 5);
  for (const edge of EDGES) expectNear(offsets(e, edge), 0);
});

it('a long stroke 2 mm inside an edge makes two pairs with a stroke in common: those edges, null, never the stroke', () => {
  // 18 mm long: it crosses the stretch like an edge. (edge of 2, edge of 3) and (edge of 3, stroke) are pairs.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[2];
  fillRect(photo, { x: b.x + 2 - 0.25, y: b.y + 2, w: 0.5, h: 18 }, INK);
  const e = measureBoxEdges(photo, H, 5);
  expect(e.boxes[1].right).toBeNull();
  expect(e.boxes[2].left).toBeNull();
  // The other eight vertical edges are measured.
  const others = e.boxes.flatMap((x, k) => [...(k === 2 ? [] : [x.left]), ...(k === 1 ? [] : [x.right])]);
  expect(others).toHaveLength(8);
  expectNear(others, 0);
});

it('a shadow over the bottom half of the row: the vertical edges are still measured, to within 0.15 mm', () => {
  // From the middle of the height of the boxes downwards, the photo is at 40 % of its brightness. In the shadow the
  // stroke stands out from the paper by about 38 levels, and outside it by about 94: measured in levels, the lower
  // stripes do not reach 60 % of the average; measured in proportion to the paper, it stands out the same in both.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[0];
  for (let y = Math.round((b.y + b.h / 2) * PX); y < photo.height; y++) {
    for (let x = 0; x < photo.width; x++) {
      const o = (y * photo.width + x) * 4;
      for (let c = 0; c < 3; c++) photo.data[o + c] = Math.round(photo.data[o + c] * 0.4);
    }
  }
  const e = measureBoxEdges(photo, H, 5);
  for (const edge of ['left', 'right'] as const) {
    for (const v of offsets(e, edge)) {
      expect(v).not.toBeNull();
      expect(Math.abs(v!)).toBeLessThanOrEqual(0.15);
    }
  }
});

// --- cropBorderIntrusion: synthetic crops of 29 x 19 mm (one T1 box minus cropInset per side), 10 px per mm. ---

const CROP_W = LAYOUT_T1.box.w - 2 * LAYOUT_T1.cropInset;
const CROP_H = LAYOUT_T1.box.h - 2 * LAYOUT_T1.cropInset;
const NO_INTRUSION = { left: false, right: false, top: false, bottom: false };
const half = STROKE_MM / 2;

/** A 0.4 mm gray edge, tilted `deg` degrees, that passes through (x, y) in the middle of the crop: steps of 0.1 mm. */
function tiltedBorder(buf: PixelBuffer, vertical: boolean, at: number, deg: number): void {
  const slope = Math.tan((deg * Math.PI) / 180);
  const length = vertical ? CROP_H : CROP_W;
  for (let t = 0; t < length; t += 0.1) {
    const n = at + (t - length / 2) * slope;
    fillRect(buf, vertical ? { x: n - half, y: t, w: STROKE_MM, h: 0.1 } : { x: t, y: n - half, w: 0.1, h: STROKE_MM }, BOX_GRAY);
  }
}

it('cropBorderIntrusion: a clean crop has no edge on any side', () => {
  expect(cropBorderIntrusion(blankBuffer(CROP_W, CROP_H))).toEqual(NO_INTRUSION);
});

it.each([
  ['left', { x: 0.8 - half, y: -1, w: STROKE_MM, h: CROP_H + 2 }],
  ['right', { x: CROP_W - 0.5 - half, y: -1, w: STROKE_MM, h: CROP_H + 2 }],
  ['top', { x: -1, y: 1.2 - half, w: CROP_W + 2, h: STROKE_MM }],
  ['bottom', { x: -1, y: CROP_H - 0.1 - half, w: CROP_W + 2, h: STROKE_MM }],
] as const)('cropBorderIntrusion: a 0.4 mm gray edge inside, on the %s side, flags only that side', (side, rect) => {
  const crop = blankBuffer(CROP_W, CROP_H);
  fillRect(crop, rect, BOX_GRAY);
  expect(cropBorderIntrusion(crop)).toEqual({ ...NO_INTRUSION, [side]: true });
});

it('cropBorderIntrusion: an edge that comes in tilted, as with the skewed homography', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  tiltedBorder(crop, true, CROP_W - 0.7, 5); // from 1.5 to -0.1 mm from the right side
  tiltedBorder(crop, false, 0.8, -2);
  expect(cropBorderIntrusion(crop)).toEqual({ ...NO_INTRUSION, right: true, top: true });
});

it('cropBorderIntrusion: an edge outside the inner 1.5 mm does not count', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  fillRect(crop, { x: 2.5 - half, y: -1, w: STROKE_MM, h: CROP_H + 2 }, BOX_GRAY);
  fillRect(crop, { x: -1, y: CROP_H - 1.8 - half, w: CROP_W + 2, h: STROKE_MM }, BOX_GRAY); // 1.8 mm from the bottom
  expect(cropBorderIntrusion(crop)).toEqual(NO_INTRUSION);
});

it('cropBorderIntrusion: writing that touches the sides is not an edge', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  fillRect(crop, { x: 0, y: 9, w: 6, h: 0.6 }, INK); // crosses the left side
  fillRect(crop, { x: 0.3, y: 2, w: 0.6, h: 12 }, INK); // runs 12 mm hugging the left side: less than 70 %
  fillRect(crop, { x: 15, y: 0, w: 0.6, h: 7 }, INK); // goes down from the top side
  fillRect(crop, { x: 4, y: CROP_H - 0.8, w: 18, h: 0.6 }, INK); // 18 of 29 mm hugging the bottom: less than 70 %
  fillRect(crop, { x: CROP_W - 3, y: 5, w: 3, h: 0.6 }, INK); // touches the right side
  expect(cropBorderIntrusion(crop)).toEqual(NO_INTRUSION);
});

it('cropBorderIntrusion: a soft shadow over a side is not an edge', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  // Up to 60 levels darker on the left side, and it lightens gradually over 8 mm.
  for (let y = 0; y < crop.height; y++) {
    for (let x = 0; x < crop.width; x++) {
      const k = Math.max(0, 1 - x / (8 * PX)) * 60;
      const o = (y * crop.width + x) * 4;
      for (let c = 0; c < 3; c++) crop.data[o + c] -= k;
    }
  }
  expect(cropBorderIntrusion(crop)).toEqual(NO_INTRUSION);
});
