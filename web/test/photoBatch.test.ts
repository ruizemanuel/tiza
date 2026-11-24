import { expect, it } from 'vitest';
import type { Mat3, QrDetection } from '@tiza/shared';
import r2Expected from '../../eval/sets/R2/expected.json';
import type { BoxEdges, CropIntrusion } from '../src/imaging/boxEdges';
import type { BoxFit } from '../src/imaging/boxFit';
import type { RectifyResult } from '../src/imaging/rectifySlip';
import type { Refinement } from '../src/imaging/refine';
import { runFileName } from '../src/lab/benchRecord';
import {
  R2_MAX_EDGE_OFFSET_MM,
  READER_IMAGES,
  REFINE_REASONS,
  batchFile,
  errorRecord,
  expectedBoxes,
  expectedProblems,
  photoRecord,
  planRun,
  refinedRecord,
  seatFromName,
  toBenchSlip,
  versionRecord,
  withFailure,
  type BatchPhoto,
  type RefinedRecord,
  type VersionRecord,
} from '../src/lab/photoBatch';

const H: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
const H2: Mat3 = [6.01, 0.02, 49.5, -0.01, 6, 70.4, 0, 0, 1];
const QR: QrDetection[] = [
  { text: 'T1:TEST0001:3:A', corners: [{ x: 98, y: 118 }, { x: 206, y: 118 }, { x: 206, y: 226 }, { x: 98, y: 226 }] },
  { text: 'T1:TEST0001:3:B', corners: [{ x: 1154, y: 508 }, { x: 1262, y: 508 }, { x: 1262, y: 616 }, { x: 1154, y: 616 }] },
];
const EDGES: BoxEdges = {
  boxes: Array.from({ length: 5 }, () => ({ left: 0.4, right: -0.3, top: 0.1, bottom: -0.2 })),
  maxAbsMm: 0.4,
  maxMeasuredAbsMm: 0.4,
  missing: 0,
};
const EDGES2: BoxEdges = {
  boxes: Array.from({ length: 5 }, () => ({ left: 0.1, right: -0.1, top: 0.05, bottom: 0 })),
  maxAbsMm: 0.1,
  maxMeasuredAbsMm: 0.1,
  missing: 0,
};
const CLEAN: CropIntrusion = { left: false, right: false, top: false, bottom: false };
const CLEAN5 = Array.from({ length: 5 }, () => CLEAN);
const INTRUDED = [{ ...CLEAN, right: true }, CLEAN, CLEAN, CLEAN, CLEAN];
const REFINED: Refinement = { refined: true, slipToImage: H2, residualMm: 0.08, boxesUsed: [1, 2, 3, 4, 5], vertices: 20, rejected: 0 };
const NOT_REFINED: Refinement = { refined: false, reason: 'too_few_vertices', pass: 1, vertices: 6, boxesUsed: [1, 3, 5] };
// Where each crop came from and whether it goes to review, as rectifyFromDetections gives them.
const PER_BOX = { boxFit: Array<BoxFit>(5).fill('box'), cropFlags: Array<boolean>(5).fill(false) };
const ALL_SLIP = { boxFit: Array<BoxFit>(5).fill('slip'), cropFlags: Array<boolean>(5).fill(true) };
const MIXED = { boxFit: ['box', 'box', 'slip', 'box', 'box'] as BoxFit[], cropFlags: [false, false, true, false, true] };
const RAW = versionRecord(H, EDGES, INTRUDED);
const REF = refinedRecord(REFINED, versionRecord(H2, EDGES2, CLEAN5), PER_BOX);
const buf = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
const rectified = (seat: number, ticketId = 'TEST0001'): RectifyResult => ({
  ok: true,
  slip: {
    ticketId, seat, boxes: [buf, buf], boxesView: buf, boxesViewReversed: buf, residualPx: 1.25, scalePxPerMm: 6.5, slipToImage: H,
    refinement: null, boxFit: ['box', 'slip'], cropFlags: [false, true],
  },
});
const record = (
  photo: string,
  result: RectifyResult,
  raw: VersionRecord | null = result.ok ? RAW : null,
  refined: RefinedRecord | null = result.ok ? REF : null,
) => photoRecord({ photo, width: 4032, height: 3024, detectMs: 210, detections: QR, result, raw, refined });

it('the seat comes from the end of the name <phone>-<light>-<number>', () => {
  expect(seatFromName('iphone-buena-1.jpg')).toBe(1);
  expect(seatFromName('moto-mala-6.JPG')).toBe(6);
  expect(seatFromName('iphone-mala-12.jpeg')).toBe(12);
  expect(seatFromName('iphone16-up.jpg')).toBeNull();
  expect(seatFromName('IMG_1590.jpg')).toBeNull();
  expect(seatFromName('moto-buena-0.jpg')).toBeNull();
  expect(seatFromName('moto-buena-100.jpg')).toBeNull();
});

it('a straightened photo saves identity, scale, the seat check and the two versions, without images', () => {
  const r = record('iphone-buena-3.jpg', rectified(3));
  expect(r).toEqual({
    photo: 'iphone-buena-3.jpg',
    width: 4032,
    height: 3024,
    detectMs: 210,
    qr: QR,
    ok: true,
    reason: null,
    error: null,
    errorStep: null,
    ticketId: 'TEST0001',
    seat: 3,
    nameSeat: 3,
    seatMatchesName: true,
    scalePxPerMm: 6.5,
    residualPx: 1.25,
    raw: {
      slipToImage: H,
      boxEdges: EDGES,
      maxEdgeOffsetMm: 0.4,
      maxMeasuredEdgeOffsetMm: 0.4,
      missingEdges: 0,
      cropIntrusion: INTRUDED,
      cropsWithIntrusion: 1,
    },
    refined: {
      refinement: REFINED,
      boxFit: ['box', 'box', 'box', 'box', 'box'],
      cropFlags: [false, false, false, false, false],
      slipToImage: H2,
      boxEdges: EDGES2,
      maxEdgeOffsetMm: 0.1,
      maxMeasuredEdgeOffsetMm: 0.1,
      missingEdges: 0,
      cropIntrusion: CLEAN5,
      cropsWithIntrusion: 0,
    },
  });
  expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  expect(versionRecord(H, null, null)).toEqual({
    slipToImage: H, boxEdges: null, maxEdgeOffsetMm: null, maxMeasuredEdgeOffsetMm: null, missingEdges: null,
    cropIntrusion: null, cropsWithIntrusion: null,
  });
  expect(record('iphone-buena-4.jpg', rectified(3)).seatMatchesName).toBe(false);
  expect(record('iphone16-up.jpg', rectified(3)).seatMatchesName).toBeNull();
});

it('a photo that is not straightened saves the reason and the QR codes; one that cannot be read, the error and the step', () => {
  expect(record('moto-mala-2.jpg', { ok: false, reason: 'one_qr' })).toEqual({
    photo: 'moto-mala-2.jpg', width: 4032, height: 3024, detectMs: 210, qr: QR,
    ok: false, reason: 'one_qr', error: null, errorStep: null, ticketId: null, seat: null, nameSeat: 2, seatMatchesName: null,
    scalePxPerMm: null, residualPx: null, raw: null, refined: null,
  });
  expect(errorRecord('raro-1.heic', 'decode', 'the browser cannot decode the image (type: image/heic)')).toEqual({
    photo: 'raro-1.heic', width: null, height: null, detectMs: null, qr: [],
    ok: false, reason: null, error: 'the browser cannot decode the image (type: image/heic)', errorStep: 'decode',
    ticketId: null, seat: null, nameSeat: 1, seatMatchesName: null, scalePxPerMm: null, residualPx: null, raw: null, refined: null,
  });
  expect(errorRecord('moto-mala-3.jpg', 'detect', 'wasm', { width: 4080, height: 3072 })).toMatchObject(
    { width: 4080, height: 3072, error: 'wasm', errorStep: 'detect', ok: false });
});

it('a failure after straightening saves ticket, seat and scale, and says at which step it failed', () => {
  const edges = withFailure(record('iphone-buena-3.jpg', rectified(3), versionRecord(H, null, null)), 'edges', 'boom');
  expect(edges).toMatchObject({
    ok: true, ticketId: 'TEST0001', seat: 3, seatMatchesName: true, scalePxPerMm: 6.5, error: 'boom', errorStep: 'edges',
    raw: { slipToImage: H, boxEdges: null, maxEdgeOffsetMm: null, missingEdges: null, cropIntrusion: null },
  });
  const refine = withFailure(record('iphone-buena-5.jpg', rectified(5), RAW, null), 'refine', 'boom');
  expect(refine).toMatchObject({ ok: true, seat: 5, raw: RAW, refined: null, error: 'boom', errorStep: 'refine' });
  const images = withFailure(record('iphone-buena-4.jpg', rectified(4)), 'images', 'no OffscreenCanvas');
  expect(images).toMatchObject({ ok: true, seat: 4, raw: RAW, refined: REF, error: 'no OffscreenCanvas', errorStep: 'images' });
  // Without edges the slip can be read anyway; without images, no; without the refined version, only with the QR one.
  const raw = planRun([edges, refine, images], r2Expected, 5, 'raw');
  expect(raw.slips.map((s) => s.photo)).toEqual(['iphone-buena-3.jpg', 'iphone-buena-5.jpg']);
  expect(raw.skipped).toEqual([{ photo: 'iphone-buena-4.jpg', reason: 'failed to build the images: no OffscreenCanvas' }]);
  const refined = planRun([edges, refine, images], r2Expected, 5, 'refined');
  expect(refined.slips.map((s) => s.photo)).toEqual(['iphone-buena-3.jpg']);
  expect(refined.skipped).toEqual([
    { photo: 'iphone-buena-5.jpg', reason: 'failed to refine with the printed edges: boom' },
    { photo: 'iphone-buena-4.jpg', reason: 'failed to build the images: no OffscreenCanvas' },
  ]);
});

it('with the refined version, each slip says whether its crops come from the refined homography or from the QR one', () => {
  const photos = [
    record('iphone-buena-1.jpg', rectified(1)),
    record('iphone-buena-2.jpg', rectified(2), RAW, refinedRecord(NOT_REFINED, versionRecord(H, EDGES, INTRUDED), ALL_SLIP)),
  ];
  expect(planRun(photos, r2Expected, 5, 'refined').slips.map((s) => [s.photo, s.refined])).toEqual(
    [['iphone-buena-1.jpg', true], ['iphone-buena-2.jpg', false]]);
  expect(planRun(photos, r2Expected, 5, 'raw').slips.map((s) => [s.photo, s.refined])).toEqual(
    [['iphone-buena-1.jpg', false], ['iphone-buena-2.jpg', false]]);
  expect(Object.keys(REFINE_REASONS)).toEqual(['too_few_vertices', 'too_few_boxes', 'no_first_boxes', 'no_last_boxes', 'degenerate']);
});

it('planRun with refined passes the cropFlags of the refined record; with raw, all true', () => {
  const photos = [
    record('iphone-buena-1.jpg', rectified(1), RAW, refinedRecord(REFINED, versionRecord(H2, EDGES2, CLEAN5), MIXED)),
    // Unrefined: rectifySlip already marks them all.
    record('iphone-buena-2.jpg', rectified(2), RAW, refinedRecord(NOT_REFINED, versionRecord(H, EDGES, INTRUDED), ALL_SLIP)),
  ];
  const refined = planRun(photos, r2Expected, 5, 'refined').slips;
  expect(refined.map((s) => s.cropFlags)).toEqual([MIXED.cropFlags, ALL_SLIP.cropFlags]);
  expect(planRun(photos, r2Expected, 5, 'raw').slips.map((s) => s.cropFlags)).toEqual([Array(5).fill(true), Array(5).fill(true)]);
  // The bench slip carries them.
  const images = { boxes: [1, 2, 3, 4, 5].map((k) => new Blob([`c${k}`])), view: new Blob(['v']), reversed: new Blob(['r']) };
  expect(toBenchSlip(refined[0], images).cropFlags).toEqual(MIXED.cropFlags);
});

it('the batch file summarizes what R2 asks for in each version: edge cap, edges without stroke, the worst and intrusion', () => {
  const at14 = { ...EDGES, maxAbsMm: 1.4, maxMeasuredAbsMm: 1.4 };
  const photos: BatchPhoto[] = [
    record('iphone-buena-1.jpg', rectified(1)),
    record('iphone-buena-2.jpg', rectified(1)),
    // Could not be refined: the refined version repeats the QR one.
    record('iphone-mala-3.jpg', rectified(3), versionRecord(H, at14, CLEAN5), refinedRecord(NOT_REFINED, versionRecord(H, at14, CLEAN5), ALL_SLIP)),
    // A photo with edges without stroke: it does not comply, and its worst measured edge (2.6) still counts for the
    // batch worst.
    record(
      'iphone-mala-4.jpg',
      rectified(4),
      versionRecord(H, { ...EDGES, maxAbsMm: null, maxMeasuredAbsMm: 2.6, missing: 2 }, CLEAN5),
      refinedRecord(REFINED, versionRecord(H2, { ...EDGES2, maxAbsMm: null, maxMeasuredAbsMm: 0.3, missing: 1 }, CLEAN5), MIXED),
    ),
    record('moto-buena-5.jpg', { ok: false, reason: 'too_small' }),
    errorRecord('moto-buena-6.jpg', 'decode', 'boom'),
    withFailure(record('moto-mala-1.jpg', rectified(1), versionRecord(H, null, null), null), 'refine', 'boom'),
  ];
  expect(photos[3].raw).toMatchObject({ maxEdgeOffsetMm: null, maxMeasuredEdgeOffsetMm: 2.6, missingEdges: 2 });
  const f = batchFile(photos, 5, '2026-11-18T12:00:00.000Z');
  expect(f).toEqual({
    kind: 'slip-batch',
    layoutId: 'T1',
    boxCount: 5,
    createdAt: '2026-11-18T12:00:00.000Z',
    maxEdgeOffsetLimitMm: R2_MAX_EDGE_OFFSET_MM,
    summary: {
      photos: 7,
      rectified: 5,
      seatMatchesName: 4,
      raw: {
        photosWithinEdgeLimit: 2,
        photosWithMissingEdges: 1,
        photosWithoutEdges: 1,
        missingEdges: 2,
        worstEdgeOffsetMm: 2.6,
        photosWithIntrusion: 2,
        cropsWithIntrusion: 2,
        photosWithoutIntrusionCheck: 1,
        photosWithinLimitWithoutIntrusion: 0,
      },
      refined: {
        refinedPhotos: 3,
        // 5 + 5 + 0 + 4 crops by their edges and 0 + 0 + 5 + 2 to review.
        boxesWithBoxFit: 14,
        boxesWithCropFlags: 7,
        photosWithinEdgeLimit: 2,
        photosWithMissingEdges: 1,
        photosWithoutEdges: 1,
        missingEdges: 1,
        worstEdgeOffsetMm: 1.4,
        photosWithIntrusion: 0,
        cropsWithIntrusion: 0,
        photosWithoutIntrusionCheck: 1,
        photosWithinLimitWithoutIntrusion: 2,
      },
    },
    photos,
  });
  expect(R2_MAX_EDGE_OFFSET_MM).toBe(1);
});

it('says how the image of each reader was built, by the end of its identifier', () => {
  expect(Object.keys(READER_IMAGES)).toEqual(['boxes_view', 'boxes_view_reversed', 'per_box', 'arbiter']);
  expect(READER_IMAGES.boxes_view).toMatch(/actual view/);
  expect(READER_IMAGES.boxes_view_reversed).toMatch(/without labels.*n\.\.1/);
});

it('the expected.json of R2 is the task table and normalizes in full', () => {
  expect(r2Expected.ticketId).toBe('TEST0001');
  expect(r2Expected.boxes).toHaveLength(30);
  expect(expectedProblems(r2Expected)).toEqual([]);
  const row = (seat: number) => r2Expected.boxes.filter((b) => b.seat === seat).map((b) => b.expected);
  expect(row(1)).toEqual(['7', '3/4', '0,5', '25%', 'A']);
  expect(row(4)).toEqual(['12', '10/12', '0,75', '100%', 'gato']);
  expect(row(5)).toEqual(['9', '1 1/2', '2,05', '33%', 'rojo']);
  expect(row(6)).toEqual(['0', '5/8', '10,1', '75%', 'sí']);
  expect(r2Expected.boxes.map((b) => b.type).slice(0, 5)).toEqual(['integer', 'fraction', 'decimal', 'percent', 'choice']);
  expect(r2Expected.boxes.filter((b) => b.n === 5).map((b) => b.type)).toEqual(['choice', 'choice', 'choice', 'word', 'word', 'word']);
});

it('flags the problems of an expected.json', () => {
  const bad = { ticketId: 'TEST0001', boxes: [
    { id: 'N1-C1', seat: 1, n: 1, expected: '7', type: 'measure' },
    { id: 'N1-C2', seat: 1, n: 2, expected: 'siete', type: 'integer' },
    { id: 'N1-C3', seat: 1, n: 3, expected: '', type: 'integer' },
  ] };
  expect(expectedProblems(bad)).toEqual(['N1-C1: the type measure is not one the reader handles', 'N1-C2: "siete" does not normalize']);
});

it('looks up the expected boxes by ticket and seat, in order, or says why not', () => {
  expect(expectedBoxes(r2Expected, 'TEST0001', 5, 5)).toEqual({ ok: true, boxes: [
    { id: 'N5-C1', expected: '9', type: 'integer' },
    { id: 'N5-C2', expected: '1 1/2', type: 'fraction' },
    { id: 'N5-C3', expected: '2,05', type: 'decimal' },
    { id: 'N5-C4', expected: '33%', type: 'percent' },
    { id: 'N5-C5', expected: 'rojo', type: 'word' },
  ] });
  expect(expectedBoxes(r2Expected, 'SETB0001', 5, 5)).toEqual({ ok: false, reason: 'ticket SETB0001 is not the one in expected.json (TEST0001)' });
  expect(expectedBoxes(r2Expected, 'TEST0001', 7, 5)).toEqual({ ok: false, reason: 'expected.json has no seat 7' });
  expect(expectedBoxes(r2Expected, 'TEST0001', 2, 3)).toEqual(
    { ok: false, reason: 'expected.json has 5 boxes for seat 2 and the slip was straightened with 3' });
});

it('plans the run with the straightened photos that have expected values, and lists the rest with their reason', () => {
  const photos: BatchPhoto[] = [
    record('iphone-buena-1.jpg', rectified(1)),
    record('iphone-buena-9.jpg', rectified(9)),
    record('moto-mala-2.jpg', { ok: false, reason: 'one_qr' }),
    errorRecord('moto-mala-3.jpg', 'decode', 'boom'),
    record('otra.jpg', rectified(1, 'SETB0001')),
  ];
  const plan = planRun(photos, r2Expected, 5, 'raw');
  expect(plan.slips.map((s) => [s.photo, s.seat, s.boxes.map((b) => b.id).join(' ')])).toEqual([
    ['iphone-buena-1.jpg', 1, 'N1-C1 N1-C2 N1-C3 N1-C4 N1-C5'],
  ]);
  expect(plan.skipped).toEqual([
    { photo: 'iphone-buena-9.jpg', reason: 'expected.json has no seat 9' },
    { photo: 'moto-mala-2.jpg', reason: 'not straightened: one_qr' },
    { photo: 'moto-mala-3.jpg', reason: 'failed to decode the photo: boom' },
    { photo: 'otra.jpg', reason: 'ticket SETB0001 is not the one in expected.json (TEST0001)' },
  ]);
});

it('builds the bench slip: one box per crop, with its type, and the two views', () => {
  const [slip] = planRun([record('iphone-buena-6.jpg', rectified(6))], r2Expected, 5, 'refined').slips;
  const crops = [1, 2, 3, 4, 5].map((k) => new Blob([`c${k}`]));
  const view = new Blob(['v']);
  const reversed = new Blob(['r']);
  const bench = toBenchSlip(slip, { boxes: crops, view, reversed });
  expect(bench.sheet).toBe('iphone-buena-6.jpg');
  expect(bench.index).toBe(1);
  expect(bench.boxes.map((b) => b.id)).toEqual(['N6-C1', 'N6-C2', 'N6-C3', 'N6-C4', 'N6-C5']);
  expect(bench.toRead.boxes.map((b) => [b.n, b.type])).toEqual(
    [[1, 'integer'], [2, 'fraction'], [3, 'decimal'], [4, 'percent'], [5, 'word']]);
  expect(bench.toRead.boxes.map((b) => b.image)).toEqual(crops);
  expect(bench.toRead.boxesView).toBe(view);
  expect(bench.toRead.boxesViewReversed).toBe(reversed);
  expect(bench.toRead.language).toBe('es');
  expect(() => toBenchSlip(slip, { boxes: crops.slice(0, 4), view, reversed })).toThrow('4 crops for 5 boxes');
});

it('the name of a run JSON carries the set, the recipe, the tiebreak, the local date and the device', () => {
  const startedAt = new Date(2026, 10, 18, 9, 30).toISOString();
  expect(runFileName({ set: 'R2', recipe: 'cloud', arbiter: true, startedAt, device: 'pc web' })).toBe('R2-cloud-arbiter-2026-11-18-pc-web.json');
  expect(runFileName({ set: 'A', recipe: 'local', arbiter: false, startedAt, device: '' })).toBe('A-local-2026-11-18-no-device.json');
});

it('the records always have the same keys, in the same order', () => {
  const keys = (r: BatchPhoto) => Object.keys(r).join(',');
  const ok = record('iphone-buena-3.jpg', rectified(3));
  expect(keys(record('moto-mala-2.jpg', { ok: false, reason: 'one_qr' }))).toBe(keys(ok));
  expect(keys(errorRecord('raro-1.heic', 'decode', 'boom'))).toBe(keys(ok));
  expect(keys(withFailure(ok, 'images', 'boom'))).toBe(keys(ok));
});
