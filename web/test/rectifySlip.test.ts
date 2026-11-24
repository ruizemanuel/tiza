import { describe, expect, it, vi } from 'vitest';
import {
  LAYOUT_T1,
  PX_PER_MM,
  applyHomography,
  boxRects,
  matchSlip,
  qrCorners,
  type Mat3,
  type QrDetection,
  type Rect,
} from '@tiza/shared';
import type { BoxEdgeOffsets, BoxEdges } from '../src/imaging/boxEdges';
import { cropBoxes } from '../src/imaging/boxFit';
import { composeMontage } from '../src/imaging/montage';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { rectifyFromDetections, rectifySlip, type RectifiedSlip, type RectifyResult } from '../src/imaging/rectifySlip';
import { warpRegion } from '../src/imaging/warp';
import { paintSlip, pixelAt } from './helpers';
import { BOX_GRAY, H, blankPhoto, drawBoxes, fillRect, tiltedDetections } from './slipPhoto';

// rectifySlip detects the QR codes with zxing; here the detector returns the detections each test sets and counts the
// times it is called.
const detector = vi.hoisted(() => ({ detections: [] as QrDetection[], calls: 0 }));
vi.mock('../src/imaging/detectQr', () => ({
  detectQrs: async () => {
    detector.calls++;
    return detector.detections;
  },
}));

const dets = (h: Mat3, seatB = 17) => [
  { text: 'T1:TEST0001:17:A', corners: qrCorners(LAYOUT_T1, 'A').map((p) => applyHomography(h, p)) },
  { text: `T1:TEST0001:${seatB}:B`, corners: qrCorners(LAYOUT_T1, 'B').map((p) => applyHomography(h, p)) },
];

// The upright slip and the same one rotated 180° in the 1400 x 760 photo of paintSlip: pixel (i, j) of one is
// (1399 - i, 759 - j) of the other.
const UPRIGHT: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
const UPSIDE_DOWN: Mat3 = [-6, 0, 1350, 0, -6, 690, 0, 0, 1];
// paintSlip paints box i (from 0) with (40i + 40, 0, 0).
const BOX_COLOURS = [40, 80, 120, 160, 200].map((r) => [r, 0, 0, 255]);

function slipOf(r: RectifyResult): RectifiedSlip {
  if (!r.ok) throw new Error(`not straightened: ${r.reason}`);
  return r.slip;
}

/** The RGBA color of a single-color buffer, or null if it has more than one. */
function uniformColour(buf: PixelBuffer): number[] | null {
  const first = Array.from(buf.data.subarray(0, 4));
  for (let o = 4; o < buf.data.length; o += 4) {
    for (let c = 0; c < 4; c++) if (buf.data[o + c] !== first[c]) return null;
  }
  return first;
}

it('returns identity, boxes and view', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  const r = rectifyFromDetections(paintSlip(h), dets(h), 5);
  expect(r.ok && [r.slip.ticketId, r.slip.seat, r.slip.boxes.length]).toEqual(['TEST0001', 17, 5]);
  expect(r.ok && [r.slip.boxesView.width, r.slip.boxesView.height]).toEqual([1720, 300]);
});
it('reports the residual and the scale of the photo', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  const r = rectifyFromDetections(paintSlip(h), dets(h), 5);
  expect(r.ok && r.slip.residualPx).toBeCloseTo(0, 6);
  expect(r.ok && r.slip.scalePxPerMm).toBeCloseTo(6, 3);
});
it('with { refine: false } returns the matchSlip matrix and does not refine', () => {
  const h: Mat3 = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1];
  const detections = dets(h);
  const r = rectifyFromDetections(paintSlip(h), detections, 5, { refine: false });
  const m = matchSlip(LAYOUT_T1, detections);
  expect(r.ok && m.ok && r.slip.slipToImage).toEqual(m.ok && m.slip.slipToImage);
  expect(r.ok && r.slip.slipToImage.map((v, i) => Math.abs(v - h[i]) < 1e-6)).toEqual(Array(9).fill(true));
  expect(r.ok && r.slip.refinement).toBeNull();
});
it('by default it tries to refine; with no printed stroke to measure, it keeps the matchSlip matrix', () => {
  // paintSlip paints the boxes filled, without the gray outline of slipSvg: there are no edges to measure.
  const h: Mat3 = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1];
  const detections = dets(h);
  const slip = slipOf(rectifyFromDetections(paintSlip(h), detections, 5));
  const m = matchSlip(LAYOUT_T1, detections);
  expect(slip.refinement).toEqual({ refined: false, reason: 'too_few_vertices', pass: 1, vertices: 0, boxesUsed: [] });
  expect(slip.slipToImage).toEqual(m.ok && m.slip.slipToImage);
});
it('rejects a photo taken from too far away', () => {
  const h: Mat3 = [3, 0, 50, 0, 3, 70, 0, 0, 1];
  expect(rectifyFromDetections(paintSlip(h), dets(h), 5)).toEqual({ ok: false, reason: 'too_small' });
});
it('propagates the reason when there are two slips', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  expect(rectifyFromDetections(paintSlip(h), dets(h, 18), 5)).toEqual({ ok: false, reason: 'multiple_slips' });
});
it('rejects a slip that goes out of the photo', () => {
  const h: Mat3 = [6, 0, -100, 0, 6, 70, 0, 0, 1];
  expect(rectifyFromDetections(paintSlip(h), dets(h), 5)).toEqual({ ok: false, reason: 'out_of_frame' });
});

describe.each([
  ['by default', {}],
  ['with { refine: false }', { refine: false }],
] as const)('box crops, %s', (_, opts) => {
  it('measure 290 x 190, go in order and each is the color of its box from edge to edge', () => {
    const slip = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 5, opts));
    // 32 x 22 mm minus cropInset (1.5 mm) per side, at 10 px per mm.
    expect(slip.boxes.map((b) => [b.width, b.height])).toEqual(Array(5).fill([290, 190]));
    expect(slip.boxes.map((b) => pixelAt(b, 145, 95))).toEqual(BOX_COLOURS);
    expect(slip.boxes.map(uniformColour)).toEqual(BOX_COLOURS);
  });
  it('the upside-down photo gives the same crops and the same view', () => {
    const upright = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 5, opts));
    const upsideDown = slipOf(rectifyFromDetections(paintSlip(UPSIDE_DOWN), dets(UPSIDE_DOWN), 5, opts));
    expect([upsideDown.ticketId, upsideDown.seat]).toEqual([upright.ticketId, upright.seat]);
    expect(upsideDown.boxes).toEqual(upright.boxes);
    expect(upsideDown.boxesView).toEqual(upright.boxesView);
  });
});

it('rectifySlip refines by default and passes the options to rectifyFromDetections', async () => {
  const photo = paintSlip(UPRIGHT);
  detector.detections = dets(UPRIGHT);
  const byDefault = await rectifySlip(photo, 5);
  expect(byDefault).toEqual(rectifyFromDetections(photo, dets(UPRIGHT), 5));
  expect(slipOf(byDefault).refinement).not.toBeNull();
  const raw = await rectifySlip(photo, 5, { refine: false });
  expect(raw).toEqual(rectifyFromDetections(photo, dets(UPRIGHT), 5, { refine: false }));
  expect(slipOf(raw).refinement).toBeNull();
});

// --- Per-box fit, crop control and reversed view. ---

/** The exact detections of the slip photographed with H: matchSlip gives H. */
const EXACT = tiltedDetections(H, 0);
const BOX_3 = boxRects(LAYOUT_T1, 5)[2];

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/** Hand-built measured edges: cropBoxes only looks at `boxes`. */
function edgesOf(boxes: BoxEdgeOffsets[]): BoxEdges {
  return { boxes, maxAbsMm: null, maxMeasuredAbsMm: null, missing: 0 };
}

/**
 * The whole slip at 10 px per mm (with H, one mm of the slip is 10 pixels of the photo), with a different color in each
 * pixel: a shifted crop does not match another.
 */
function texturedPhoto(): PixelBuffer {
  const photo = blankPhoto();
  for (let y = 0; y < photo.height; y++) {
    for (let x = 0; x < photo.width; x++) photo.data.set([x & 255, y & 255, ((x >> 8) << 4) | (y >> 8), 255], (y * photo.width + x) * 4);
  }
  return photo;
}

it('on the exact synthetic slip: refines, boxFit all box, crops of 290 x 190 and cropFlags all false', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const slip = slipOf(rectifyFromDetections(photo, EXACT, 5));
  expect(slip.refinement?.refined).toBe(true);
  expect(slip.boxFit).toEqual(Array(5).fill('box'));
  expect(slip.boxes.map((b) => [b.width, b.height])).toEqual(Array(5).fill([290, 190]));
  expect(slip.cropFlags).toEqual(Array(5).fill(false));
});

it('cropFlags marks only the crop that has a printed edge inside', () => {
  // A gray line like the printed stroke, 1.2 mm inside the left side of the box 2 crop: at 2.7 mm from the edge, it
  // does not pair with it (2 ± 0.4 mm), so the edges are still measured.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[1];
  fillRect(photo, { x: b.x + LAYOUT_T1.cropInset + 1.2 - 0.2, y: b.y, w: 0.4, h: b.h }, BOX_GRAY);
  const slip = slipOf(rectifyFromDetections(photo, EXACT, 5));
  expect(slip.refinement?.refined).toBe(true);
  expect(slip.boxFit).toEqual(Array(5).fill('box'));
  expect(slip.cropFlags).toEqual([false, true, false, false, false]);
});

it('cropBoxes: box 3 with left and right at +0.8 mm comes out 8 pixels further right, with boxFit box', () => {
  const photo = texturedPhoto();
  const zero: BoxEdgeOffsets = { left: 0, right: 0, top: 0, bottom: 0 };
  const base = cropBoxes(photo, H, 5, edgesOf(Array(5).fill(zero)));
  const shifted = cropBoxes(photo, H, 5, edgesOf(Array.from({ length: 5 }, (_, k) => (k === 2 ? { ...zero, left: 0.8, right: 0.8 } : zero))));
  expect(base.boxFit).toEqual(Array(5).fill('box'));
  expect(shifted.boxFit).toEqual(Array(5).fill('box'));
  const [b, s] = [base.boxes[2], shifted.boxes[2]];
  expect([s.width, s.height]).toEqual([290, 190]);
  // The crop without shift starts at pixel (775, 705) of the photo; the shifted one, 8 pixels further right.
  expect(pixelAt(b, 0, 0)).toEqual(pixelAt(photo, 775, 705));
  expect(pixelAt(s, 0, 0)).toEqual(pixelAt(photo, 783, 705));
  for (const [x, y] of [[0, 0], [100, 50], [281, 189]]) expect(pixelAt(s, x, y)).toEqual(pixelAt(b, x + 8, y));
  // The other boxes do not change.
  for (const k of [0, 1, 3, 4]) expect(shifted.boxes[k]).toEqual(base.boxes[k]);
});

it('cropBoxes: with one edge of box 3 not measured, its crop comes from the matrix and boxFit is slip', () => {
  const photo = texturedPhoto();
  const off: BoxEdgeOffsets = { left: 0.8, right: 0.8, top: 0, bottom: 0 };
  const r = cropBoxes(photo, H, 5, edgesOf(Array.from({ length: 5 }, (_, k) => (k === 2 ? { ...off, top: null } : off))));
  expect(r.boxFit).toEqual(['box', 'box', 'slip', 'box', 'box']);
  expect(r.boxes[2]).toEqual(warpRegion(photo, H, inset(BOX_3, LAYOUT_T1.cropInset), PX_PER_MM));
  expect(pixelAt(r.boxes[2], 0, 0)).toEqual(pixelAt(photo, 775, 705));
});

it('a photo without printed boxes is not refined: boxFit all slip and cropFlags all true', () => {
  const slip = slipOf(rectifyFromDetections(blankPhoto(), EXACT, 5));
  expect(slip.refinement).toMatchObject({ refined: false, reason: 'too_few_vertices' });
  expect(slip.boxFit).toEqual(Array(5).fill('slip'));
  expect(slip.cropFlags).toEqual(Array(5).fill(true));
});

it('with { refine: false } the edges are not measured: boxFit all slip and cropFlags all true', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const slip = slipOf(rectifyFromDetections(photo, EXACT, 5, { refine: false }));
  expect(slip.refinement).toBeNull();
  expect(slip.boxFit).toEqual(Array(5).fill('slip'));
  expect(slip.cropFlags).toEqual(Array(5).fill(true));
});

it('boxesViewReversed has the crops in reverse order', () => {
  const slip = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 5));
  expect(slip.boxesViewReversed).toEqual(composeMontage(slip.boxes, [4, 3, 2, 1, 0]));
  // First box 5 and then 4: crops of 290 px with gaps of 20.
  expect(pixelAt(slip.boxesViewReversed, 145, 95)).toEqual(BOX_COLOURS[4]);
  expect(pixelAt(slip.boxesViewReversed, 290 + 20 + 145, 95)).toEqual(BOX_COLOURS[3]);
  const three = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 3));
  expect(three.boxesViewReversed).toEqual(composeMontage(three.boxes, [2, 1, 0]));
});

it.each([0, 6])('boxCount %d throws RangeError before looking at the QR codes', async (n) => {
  const photo: PixelBuffer = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  // With no QR, matchSlip would answer no_qr: throwing shows that boxCount is validated first.
  expect(() => rectifyFromDetections(photo, [], n)).toThrow(RangeError);
  detector.calls = 0;
  await expect(rectifySlip(photo, n)).rejects.toThrow(RangeError);
  expect(detector.calls).toBe(0);
});
