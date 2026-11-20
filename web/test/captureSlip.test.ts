import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QrDetection } from '@tiza/shared';
import type { CaptureContext, CaptureResult, CapturedSlip } from '../src/capture/captureSlip';
import { PhotoTooLargeError, type PixelBuffer } from '../src/imaging/pixelBuffer';
import { rectifyFromDetections, type RectifiedSlip } from '../src/imaging/rectifySlip';
import { baselineJpeg } from './jpegBytes';
import { H, blankPhoto, drawBoxes, tiltedDetections } from './slipPhoto';

// captureSlip decodifica con fileToPixelBuffer (createImageBitmap, solo navegador): acá lo simula cada prueba, y así se
// ve si llegó a decodificar.
const decoder = vi.hoisted(() => ({ fileToPixelBuffer: vi.fn<(file: Blob) => Promise<PixelBuffer>>() }));
vi.mock('../src/imaging/pixelBuffer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/imaging/pixelBuffer')>()),
  fileToPixelBuffer: decoder.fileToPixelBuffer,
}));

const { MAX_IMAGES_BYTES, captureFromPixels, captureSlip } = await import('../src/capture/captureSlip');

const NOW = 1_763_640_000_000;

function context(over: Partial<CaptureContext> = {}): CaptureContext {
  return { ticketId: 'TEST0001', boxCount: 5, seatCount: 14, deviceId: 'device-1', now: NOW, newId: () => 'capture-1', sample: false, ...over };
}

/** La tira sintética exacta, con el trazo impreso de los casilleros: se refina. */
function printedPhoto(): PixelBuffer {
  const photo = blankPhoto();
  drawBoxes(photo);
  return photo;
}

const detectWith = (detections: QrDetection[]) => async () => detections;

interface EncodeCall { buf: PixelBuffer; quality: number }

/**
 * Un codificador falso que anota cada llamada. Por defecto devuelve el ancho y el alto del búfer y la calidad en
 * centésimos: así se ve qué imagen se codificó y con qué calidad. Con `size`, devuelve esa cantidad de bytes, con la
 * calidad en el primero.
 */
function fakeEncoder(size?: (quality: number) => number) {
  const calls: EncodeCall[] = [];
  const encode = async (buf: PixelBuffer, quality: number) => {
    calls.push({ buf, quality });
    if (!size) return mark(buf, quality);
    const out = new Uint8Array(size(quality));
    out[0] = Math.round(quality * 100);
    return out;
  };
  return { calls, encode };
}

function mark(buf: PixelBuffer, quality: number): Uint8Array {
  return Uint8Array.of(buf.width >> 8, buf.width & 255, buf.height >> 8, buf.height & 255, Math.round(quality * 100));
}

function capturedOf(r: CaptureResult): CapturedSlip {
  if (!r.ok) throw new Error(`rechazada: ${r.reason} (${r.detail})`);
  return r.captured;
}

/** Lo que da rectifyFromDetections por su cuenta con la misma foto: los búferes que tendría que codificar la captura. */
function rectified(photo: PixelBuffer, detections: QrDetection[], boxCount = 5): RectifiedSlip {
  const r = rectifyFromDetections(photo, detections, boxCount);
  if (!r.ok) throw new Error(r.reason);
  return r.slip;
}

const dims = (b: PixelBuffer) => `${b.width}x${b.height}`;

describe('captureFromPixels', () => {
  it('camino feliz: la tira con los campos de la captura y las imágenes en JPEG, sin la foto original', async () => {
    const photo = printedPhoto();
    const detections = tiltedDetections(H, 0, 3);
    const newId = vi.fn(() => 'capture-1');
    const { calls, encode } = fakeEncoder();
    const { slip, images } = capturedOf(await captureFromPixels(photo, context({ newId }), detectWith(detections), encode));

    expect(newId).toHaveBeenCalledTimes(1);
    expect(slip).toStrictEqual({
      ticketId: 'TEST0001',
      seat: 3,
      captureId: 'capture-1',
      capturedAt: NOW,
      capturedBy: 'device-1',
      boxCount: 5,
      refined: true,
      cropFlags: [false, false, false, false, false],
      boxFit: ['box', 'box', 'box', 'box', 'box'],
      sample: false,
      claim: null,
      attempts: { captureId: 'capture-1', log: {}, exhaustedBoxes: [] },
    });

    expect(Object.keys(images).sort()).toEqual(['boxes', 'boxesView', 'boxesViewReversed', 'captureId', 'deleteAfter', 'seat', 'ticketId']);
    expect([images.ticketId, images.seat, images.captureId, images.deleteAfter]).toEqual(['TEST0001', 3, 'capture-1', null]);
    // La vista con 0,85, cada recorte con 0,9 y la vista invertida con 0,85.
    const expected = rectified(photo, detections);
    expect(images.boxesView).toEqual(mark(expected.boxesView, 0.85));
    expect(images.boxes).toEqual(expected.boxes.map((b) => mark(b, 0.9)));
    expect(images.boxesViewReversed).toEqual(mark(expected.boxesViewReversed, 0.85));

    // Una sola ronda de JPEG (vista, 5 recortes, vista invertida) y nunca la foto entera.
    expect(calls).toHaveLength(7);
    expect(calls.some((c) => c.buf === photo || dims(c.buf) === dims(photo))).toBe(false);
  });

  it('sample sale del contexto', async () => {
    const r = await captureFromPixels(printedPhoto(), context({ sample: true }), detectWith(tiltedDetections(H, 0, 3)), fakeEncoder().encode);
    expect(capturedOf(r).slip.sample).toBe(true);
  });

  it('con boxCount 4: 4 recortes y boxCount 4 en la tira', async () => {
    const { slip, images } = capturedOf(await captureFromPixels(printedPhoto(), context({ boxCount: 4 }), detectWith(tiltedDetections(H, 0, 3)), fakeEncoder().encode));
    expect(slip.boxCount).toBe(4);
    expect(images.boxes).toHaveLength(4);
    expect(slip.cropFlags).toHaveLength(4);
    expect(slip.boxFit).toHaveLength(4);
  });

  it('una tira de otro ticket → other_ticket con su id, antes de enderezar', async () => {
    const { calls, encode } = fakeEncoder();
    const newId = vi.fn(() => 'capture-1');
    const both = tiltedDetections(H, 0, 3);
    expect(await captureFromPixels(printedPhoto(), context({ ticketId: 'K7M2Q9XA', newId }), detectWith(both), encode))
      .toEqual({ ok: false, reason: 'other_ticket', detail: 'TEST0001' });
    // Con un solo QR, enderezar daría one_qr: la comprobación va antes.
    expect(await captureFromPixels(printedPhoto(), context({ ticketId: 'K7M2Q9XA' }), detectWith([both[1]]), encode))
      .toEqual({ ok: false, reason: 'other_ticket', detail: 'TEST0001' });
    // Una tira de este ticket con otra de otro ticket en la misma foto: también.
    const other = tiltedDetections(H, 0, 3).map((d) => ({ ...d, text: d.text.replace('TEST0001', 'R2X5K7QA') }));
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([...both, other[0]]), encode))
      .toEqual({ ok: false, reason: 'other_ticket', detail: 'R2X5K7QA' });
    expect(calls).toHaveLength(0);
    expect(newId).not.toHaveBeenCalled();
  });

  it('el N.º 15 con seatCount 14 → seat_out_of_range con el número, antes de enderezar', async () => {
    const { calls, encode } = fakeEncoder();
    const both = tiltedDetections(H, 0, 15);
    expect(await captureFromPixels(printedPhoto(), context({ seatCount: 14 }), detectWith(both), encode))
      .toEqual({ ok: false, reason: 'seat_out_of_range', detail: '15' });
    expect(await captureFromPixels(printedPhoto(), context({ seatCount: 14 }), detectWith([both[0]]), encode))
      .toEqual({ ok: false, reason: 'seat_out_of_range', detail: '15' });
    expect(calls).toHaveLength(0);
    // El 14 sí está.
    expect(capturedOf(await captureFromPixels(printedPhoto(), context({ seatCount: 14 }), detectWith(tiltedDetections(H, 0, 14)), encode)).slip.seat).toBe(14);
  });

  it('un QR que no es de Tiza no cuenta como otro ticket', async () => {
    const detections = [...tiltedDetections(H, 0, 3), { text: 'https://example.com', corners: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 9 }] }];
    expect(capturedOf(await captureFromPixels(printedPhoto(), context(), detectWith(detections), fakeEncoder().encode)).slip.seat).toBe(3);
  });

  it('las fallas de enderezar pasan tal cual, sin codificar nada', async () => {
    const { calls, encode } = fakeEncoder();
    const both = tiltedDetections(H, 0, 3);
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([]), encode)).toEqual({ ok: false, reason: 'no_qr', detail: '' });
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([both[0]]), encode)).toEqual({ ok: false, reason: 'one_qr', detail: '' });
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([{ ...both[0], text: 'hola' }]), encode))
      .toEqual({ ok: false, reason: 'bad_payload', detail: '' });
    expect(calls).toHaveLength(0);
  });

  it('una foto sin casilleros impresos → refined: false, todo cropFlags en true y boxFit en slip, y se guarda igual', async () => {
    const { slip, images } = capturedOf(await captureFromPixels(blankPhoto(), context(), detectWith(tiltedDetections(H, 0, 3)), fakeEncoder().encode));
    expect(slip.refined).toBe(false);
    expect(slip.cropFlags).toEqual([true, true, true, true, true]);
    expect(slip.boxFit).toEqual(['slip', 'slip', 'slip', 'slip', 'slip']);
    expect(images.boxes).toHaveLength(5);
  });

  it('si el total pasa de MAX_IMAGES_BYTES, recodifica todo con 0,15 menos de calidad, sin bajar de 0,5', async () => {
    expect(MAX_IMAGES_BYTES).toBe(900_000);
    // 7 imágenes de 150 000 bytes (1 050 000) mientras la calidad pasa de 0,6; con 0,6 o menos, de 100 000 (700 000).
    const { calls, encode } = fakeEncoder((q) => (q > 0.6 ? 150_000 : 100_000));
    const photo = printedPhoto();
    const detections = tiltedDetections(H, 0, 3);
    const { images } = capturedOf(await captureFromPixels(photo, context(), detectWith(detections), encode));
    const expected = rectified(photo, detections);
    const qualitiesOf = (b: PixelBuffer) => calls.filter((c) => dims(c.buf) === dims(b)).map((c) => c.quality);
    expect(qualitiesOf(expected.boxesView)).toEqual([0.85, 0.7, 0.55]);
    expect(qualitiesOf(expected.boxesViewReversed)).toEqual([0.85, 0.7, 0.55]);
    // Los 5 recortes miden lo mismo: 5 llamadas por ronda.
    expect(qualitiesOf(expected.boxes[0])).toEqual([0.9, 0.75, 0.6].flatMap((q) => Array(5).fill(q)));
    // Lo guardado es la tercera ronda.
    expect(images.boxesView[0]).toBe(55);
    expect(images.boxesViewReversed[0]).toBe(55);
    expect(images.boxes.map((b) => [b.length, b[0]])).toEqual(Array(5).fill([100_000, 60]));
  });

  it('un encode que devuelve 1 MB por imagen → images_too_large, después de bajar la calidad hasta 0,5', async () => {
    const { calls, encode } = fakeEncoder(() => 1_000_000);
    const photo = printedPhoto();
    const detections = tiltedDetections(H, 0, 3);
    const newId = vi.fn(() => 'capture-1');
    const r = await captureFromPixels(photo, context({ newId }), detectWith(detections), encode);
    expect(r).toEqual({ ok: false, reason: 'images_too_large', detail: '7000000' });
    const expected = rectified(photo, detections);
    const qualitiesOf = (b: PixelBuffer) => [...new Set(calls.filter((c) => dims(c.buf) === dims(b)).map((c) => c.quality))];
    expect(qualitiesOf(expected.boxesView)).toEqual([0.85, 0.7, 0.55, 0.5]);
    expect(qualitiesOf(expected.boxesViewReversed)).toEqual([0.85, 0.7, 0.55, 0.5]);
    expect(qualitiesOf(expected.boxes[0])).toEqual([0.9, 0.75, 0.6, 0.5]);
    // Cuatro rondas de 7 imágenes, ninguna por debajo de 0,5.
    expect(calls).toHaveLength(28);
    expect(Math.min(...calls.map((c) => c.quality))).toBe(0.5);
    expect(newId).not.toHaveBeenCalled();
  });
});

describe('captureSlip (navegador)', () => {
  beforeEach(() => {
    decoder.fileToPixelBuffer.mockReset();
  });

  it('un JPEG de 50 MP se rechaza con photo_too_large por su encabezado, sin decodificarlo', async () => {
    const file = new Blob([baselineJpeg(8160, 6120)], { type: 'image/jpeg' });
    expect(await captureSlip(file, context())).toEqual({ ok: false, reason: 'photo_too_large', detail: '8160x6120' });
    expect(decoder.fileToPixelBuffer).not.toHaveBeenCalled();
  });

  it('un JPEG de 12 MP pasa el encabezado y se decodifica; si no se puede → decode_failed con el mensaje', async () => {
    decoder.fileToPixelBuffer.mockRejectedValue(new Error('el navegador no puede decodificar la imagen (tipo: image/jpeg)'));
    const file = new Blob([baselineJpeg(4000, 3000)], { type: 'image/jpeg' });
    expect(await captureSlip(file, context())).toEqual({
      ok: false,
      reason: 'decode_failed',
      detail: 'el navegador no puede decodificar la imagen (tipo: image/jpeg)',
    });
    expect(decoder.fileToPixelBuffer).toHaveBeenCalledWith(file);
  });

  it('sin tamaño en el encabezado (otro formato), el tope lo pone fileToPixelBuffer: PhotoTooLargeError → photo_too_large', async () => {
    decoder.fileToPixelBuffer.mockRejectedValue(new PhotoTooLargeError(9000, 6000));
    const file = new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)], { type: 'image/png' });
    expect(await captureSlip(file, context())).toEqual({ ok: false, reason: 'photo_too_large', detail: '9000x6000' });
    expect(decoder.fileToPixelBuffer).toHaveBeenCalledTimes(1);
  });
});
