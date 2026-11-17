import { expect, it } from 'vitest';
import type { Mat3, QrDetection } from '@tiza/shared';
import r2Expected from '../../eval/sets/R2/expected.json';
import type { BoxEdges } from '../src/imaging/boxEdges';
import type { RectifyResult } from '../src/imaging/rectifySlip';
import { runFileName } from '../src/lab/benchRecord';
import {
  R2_MAX_EDGE_OFFSET_MM,
  READER_IMAGES,
  batchFile,
  errorRecord,
  expectedBoxes,
  expectedProblems,
  photoRecord,
  planRun,
  seatFromName,
  toBenchSlip,
  withFailure,
  type BatchPhoto,
} from '../src/lab/photoBatch';

const H: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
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
const buf = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
const rectified = (seat: number, ticketId = 'TEST0001'): RectifyResult => ({
  ok: true,
  slip: { ticketId, seat, boxes: [buf, buf], boxesView: buf, residualPx: 1.25, scalePxPerMm: 6.5, slipToImage: H },
});
const record = (photo: string, result: RectifyResult, boxEdges: BoxEdges | null = result.ok ? EDGES : null) =>
  photoRecord({ photo, width: 4032, height: 3024, detectMs: 210, detections: QR, result, boxEdges });

it('el N.º sale del final del nombre <telefono>-<luz>-<numero>', () => {
  expect(seatFromName('iphone-buena-1.jpg')).toBe(1);
  expect(seatFromName('moto-mala-6.JPG')).toBe(6);
  expect(seatFromName('iphone-mala-12.jpeg')).toBe(12);
  expect(seatFromName('iphone16-up.jpg')).toBeNull();
  expect(seatFromName('IMG_1590.jpg')).toBeNull();
  expect(seatFromName('moto-buena-0.jpg')).toBeNull();
  expect(seatFromName('moto-buena-100.jpg')).toBeNull();
});

it('una foto enderezada guarda identidad, escala, matriz, bordes y el chequeo del N.º, sin imágenes', () => {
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
    slipToImage: H,
    boxEdges: EDGES,
    maxEdgeOffsetMm: 0.4,
    maxMeasuredEdgeOffsetMm: 0.4,
    missingEdges: 0,
  });
  expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  expect(record('iphone-buena-4.jpg', rectified(3)).seatMatchesName).toBe(false);
  expect(record('iphone16-up.jpg', rectified(3)).seatMatchesName).toBeNull();
});

it('una foto que no se endereza guarda el motivo y los QR; una que no se lee, el error y el paso', () => {
  expect(record('moto-mala-2.jpg', { ok: false, reason: 'one_qr' })).toEqual({
    photo: 'moto-mala-2.jpg', width: 4032, height: 3024, detectMs: 210, qr: QR,
    ok: false, reason: 'one_qr', error: null, errorStep: null, ticketId: null, seat: null, nameSeat: 2, seatMatchesName: null,
    scalePxPerMm: null, residualPx: null, slipToImage: null, boxEdges: null,
    maxEdgeOffsetMm: null, maxMeasuredEdgeOffsetMm: null, missingEdges: null,
  });
  expect(errorRecord('raro-1.heic', 'decode', 'el navegador no puede decodificar la imagen (tipo: image/heic)')).toEqual({
    photo: 'raro-1.heic', width: null, height: null, detectMs: null, qr: [],
    ok: false, reason: null, error: 'el navegador no puede decodificar la imagen (tipo: image/heic)', errorStep: 'decode',
    ticketId: null, seat: null, nameSeat: 1, seatMatchesName: null, scalePxPerMm: null, residualPx: null, slipToImage: null,
    boxEdges: null, maxEdgeOffsetMm: null, maxMeasuredEdgeOffsetMm: null, missingEdges: null,
  });
  expect(errorRecord('moto-mala-3.jpg', 'detect', 'wasm', { width: 4080, height: 3072 })).toMatchObject(
    { width: 4080, height: 3072, error: 'wasm', errorStep: 'detect', ok: false });
});

it('una falla después de enderezar guarda ticket, N.º y escala, y dice en qué paso falló', () => {
  const edges = withFailure(record('iphone-buena-3.jpg', rectified(3), null), 'edges', 'boom');
  expect(edges).toMatchObject({
    ok: true, ticketId: 'TEST0001', seat: 3, seatMatchesName: true, scalePxPerMm: 6.5, slipToImage: H,
    error: 'boom', errorStep: 'edges', boxEdges: null, maxEdgeOffsetMm: null, missingEdges: null,
  });
  const images = withFailure(record('iphone-buena-4.jpg', rectified(4)), 'images', 'sin OffscreenCanvas');
  expect(images).toMatchObject({ ok: true, seat: 4, boxEdges: EDGES, error: 'sin OffscreenCanvas', errorStep: 'images' });
  // Sin bordes la tira se puede leer igual; sin imágenes, no.
  const plan = planRun([edges, images], r2Expected, 5);
  expect(plan.slips.map((s) => s.photo)).toEqual(['iphone-buena-3.jpg']);
  expect(plan.skipped).toEqual([{ photo: 'iphone-buena-4.jpg', reason: 'falló armar las imágenes: sin OffscreenCanvas' }]);
});

it('el archivo del lote resume lo que pide R2: fotos dentro del tope, bordes sin trazo y el peor medido', () => {
  const photos: BatchPhoto[] = [
    record('iphone-buena-1.jpg', rectified(1)),
    record('iphone-buena-2.jpg', rectified(1)),
    record('iphone-mala-3.jpg', rectified(3), { ...EDGES, maxAbsMm: 1.4, maxMeasuredAbsMm: 1.4 }),
    // Una foto con dos bordes sin trazo: no cumple, y su peor borde medido (2,6) igual cuenta para el peor del lote.
    record('iphone-mala-4.jpg', rectified(4), { ...EDGES, maxAbsMm: null, maxMeasuredAbsMm: 2.6, missing: 2 }),
    record('moto-buena-5.jpg', { ok: false, reason: 'too_small' }),
    errorRecord('moto-buena-6.jpg', 'decode', 'boom'),
    withFailure(record('moto-mala-1.jpg', rectified(1), null), 'edges', 'boom'),
  ];
  expect(photos[3]).toMatchObject({ maxEdgeOffsetMm: null, maxMeasuredEdgeOffsetMm: 2.6, missingEdges: 2 });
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
      photosWithinEdgeLimit: 2,
      photosWithMissingEdges: 1,
      photosWithoutEdges: 1,
      missingEdges: 2,
      worstEdgeOffsetMm: 2.6,
    },
    photos,
  });
  expect(R2_MAX_EDGE_OFFSET_MM).toBe(1);
});

it('dice cómo se armó la imagen de cada lector, por el final de su identificador', () => {
  expect(Object.keys(READER_IMAGES)).toEqual(['boxes_view', 'boxes_view_reversed', 'per_box', 'arbiter']);
  expect(READER_IMAGES.boxes_view).toMatch(/vista real/);
  expect(READER_IMAGES.boxes_view_reversed).toMatch(/sin rótulos.*n\.\.1/);
});

it('expected.json de R2 es la tabla de la tarea y normaliza entero', () => {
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

it('señala los problemas de un expected.json', () => {
  const bad = { ticketId: 'TEST0001', boxes: [
    { id: 'N1-C1', seat: 1, n: 1, expected: '7', type: 'measure' },
    { id: 'N1-C2', seat: 1, n: 2, expected: 'siete', type: 'integer' },
    { id: 'N1-C3', seat: 1, n: 3, expected: '', type: 'integer' },
  ] };
  expect(expectedProblems(bad)).toEqual(['N1-C1: el tipo measure no es del lector', 'N1-C2: «siete» no normaliza']);
});

it('busca los casilleros esperados por ticket y N.º, en orden, o dice por qué no', () => {
  expect(expectedBoxes(r2Expected, 'TEST0001', 5, 5)).toEqual({ ok: true, boxes: [
    { id: 'N5-C1', expected: '9', type: 'integer' },
    { id: 'N5-C2', expected: '1 1/2', type: 'fraction' },
    { id: 'N5-C3', expected: '2,05', type: 'decimal' },
    { id: 'N5-C4', expected: '33%', type: 'percent' },
    { id: 'N5-C5', expected: 'rojo', type: 'word' },
  ] });
  expect(expectedBoxes(r2Expected, 'SETB0001', 5, 5)).toEqual({ ok: false, reason: 'el ticket SETB0001 no es el de expected.json (TEST0001)' });
  expect(expectedBoxes(r2Expected, 'TEST0001', 7, 5)).toEqual({ ok: false, reason: 'expected.json no tiene el N.º 7' });
  expect(expectedBoxes(r2Expected, 'TEST0001', 2, 3)).toEqual(
    { ok: false, reason: 'expected.json tiene 5 casilleros para el N.º 2 y la tira se enderezó con 3' });
});

it('planifica la corrida con las fotos enderezadas que tienen esperados, y lista las demás con su motivo', () => {
  const photos: BatchPhoto[] = [
    record('iphone-buena-1.jpg', rectified(1)),
    record('iphone-buena-9.jpg', rectified(9)),
    record('moto-mala-2.jpg', { ok: false, reason: 'one_qr' }),
    errorRecord('moto-mala-3.jpg', 'decode', 'boom'),
    record('otra.jpg', rectified(1, 'SETB0001')),
  ];
  const plan = planRun(photos, r2Expected, 5);
  expect(plan.slips.map((s) => [s.photo, s.seat, s.boxes.map((b) => b.id).join(' ')])).toEqual([
    ['iphone-buena-1.jpg', 1, 'N1-C1 N1-C2 N1-C3 N1-C4 N1-C5'],
  ]);
  expect(plan.skipped).toEqual([
    { photo: 'iphone-buena-9.jpg', reason: 'expected.json no tiene el N.º 9' },
    { photo: 'moto-mala-2.jpg', reason: 'no se enderezó: one_qr' },
    { photo: 'moto-mala-3.jpg', reason: 'falló decodificar la foto: boom' },
    { photo: 'otra.jpg', reason: 'el ticket SETB0001 no es el de expected.json (TEST0001)' },
  ]);
});

it('arma la tira del banco: un casillero por recorte, con su tipo, y las dos vistas', () => {
  const [slip] = planRun([record('iphone-buena-6.jpg', rectified(6))], r2Expected, 5).slips;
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
  expect(() => toBenchSlip(slip, { boxes: crops.slice(0, 4), view, reversed })).toThrow('4 recortes para 5 casilleros');
});

it('el nombre del JSON de una corrida lleva el conjunto, la receta, el desempate, la fecha local y el equipo', () => {
  const startedAt = new Date(2026, 10, 18, 9, 30).toISOString();
  expect(runFileName({ set: 'R2', recipe: 'cloud', arbiter: true, startedAt, device: 'pc web' })).toBe('R2-cloud-arbiter-2026-11-18-pc-web.json');
  expect(runFileName({ set: 'A', recipe: 'local', arbiter: false, startedAt, device: '' })).toBe('A-local-2026-11-18-sin-equipo.json');
});

it('los registros tienen siempre las mismas claves, en el mismo orden', () => {
  const keys = (r: BatchPhoto) => Object.keys(r).join(',');
  const ok = record('iphone-buena-3.jpg', rectified(3));
  expect(keys(record('moto-mala-2.jpg', { ok: false, reason: 'one_qr' }))).toBe(keys(ok));
  expect(keys(errorRecord('raro-1.heic', 'decode', 'boom'))).toBe(keys(ok));
  expect(keys(withFailure(ok, 'images', 'boom'))).toBe(keys(ok));
});
