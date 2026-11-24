import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QrDetection } from '@tiza/shared';
import type { CaptureContext, CaptureResult, CapturedSlip } from '../src/capture/captureSlip';
import { PhotoTooLargeError, type PixelBuffer } from '../src/imaging/pixelBuffer';
import { rectifyFromDetections, type RectifiedSlip } from '../src/imaging/rectifySlip';
import { baselineJpeg } from './jpegBytes';
import { H, blankPhoto, drawBoxes, tiltedDetections } from './slipPhoto';

// captureSlip decodes with fileToPixelBuffer (createImageBitmap, browser only): each test mocks it here, which shows
// whether it got as far as decoding.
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

/** The exact synthetic slip, with the box strokes printed: it is refined. */
function printedPhoto(): PixelBuffer {
  const photo = blankPhoto();
  drawBoxes(photo);
  return photo;
}

const detectWith = (detections: QrDetection[]) => async () => detections;

interface EncodeCall { buf: PixelBuffer; quality: number }

/**
 * A fake encoder that records each call. By default it returns the buffer's width and height and the quality in
 * hundredths: this shows which image was encoded and at what quality. With `size`, it returns that number of bytes,
 * with the quality in the first.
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
  if (!r.ok) throw new Error(`rejected: ${r.reason} (${r.detail})`);
  return r.captured;
}

/** What rectifyFromDetections gives on its own with the same photo: the buffers the capture would have to encode. */
function rectified(photo: PixelBuffer, detections: QrDetection[], boxCount = 5): RectifiedSlip {
  const r = rectifyFromDetections(photo, detections, boxCount);
  if (!r.ok) throw new Error(r.reason);
  return r.slip;
}

const dims = (b: PixelBuffer) => `${b.width}x${b.height}`;

describe('captureFromPixels', () => {
  it('happy path: the slip with the capture fields and the images as JPEG, without the original photo', async () => {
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
    // The view at 0.85, each crop at 0.9 and the reversed view at 0.85.
    const expected = rectified(photo, detections);
    expect(images.boxesView).toEqual(mark(expected.boxesView, 0.85));
    expect(images.boxes).toEqual(expected.boxes.map((b) => mark(b, 0.9)));
    expect(images.boxesViewReversed).toEqual(mark(expected.boxesViewReversed, 0.85));

    // A single JPEG round (view, 5 crops, reversed view) and never the whole photo.
    expect(calls).toHaveLength(7);
    expect(calls.some((c) => c.buf === photo || dims(c.buf) === dims(photo))).toBe(false);
  });

  it('sample comes from the context', async () => {
    const r = await captureFromPixels(printedPhoto(), context({ sample: true }), detectWith(tiltedDetections(H, 0, 3)), fakeEncoder().encode);
    expect(capturedOf(r).slip.sample).toBe(true);
  });

  it('with boxCount 4: 4 crops and boxCount 4 in the slip', async () => {
    const { slip, images } = capturedOf(await captureFromPixels(printedPhoto(), context({ boxCount: 4 }), detectWith(tiltedDetections(H, 0, 3)), fakeEncoder().encode));
    expect(slip.boxCount).toBe(4);
    expect(images.boxes).toHaveLength(4);
    expect(slip.cropFlags).toHaveLength(4);
    expect(slip.boxFit).toHaveLength(4);
  });

  it('a slip from another ticket → other_ticket with its id, before straightening', async () => {
    const { calls, encode } = fakeEncoder();
    const newId = vi.fn(() => 'capture-1');
    const both = tiltedDetections(H, 0, 3);
    expect(await captureFromPixels(printedPhoto(), context({ ticketId: 'K7M2Q9XA', newId }), detectWith(both), encode))
      .toEqual({ ok: false, reason: 'other_ticket', detail: 'TEST0001' });
    // With a single QR, straightening would give one_qr: the check comes first.
    expect(await captureFromPixels(printedPhoto(), context({ ticketId: 'K7M2Q9XA' }), detectWith([both[1]]), encode))
      .toEqual({ ok: false, reason: 'other_ticket', detail: 'TEST0001' });
    // A slip of this ticket with one of another ticket in the same photo: also.
    const other = tiltedDetections(H, 0, 3).map((d) => ({ ...d, text: d.text.replace('TEST0001', 'R2X5K7QA') }));
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([...both, other[0]]), encode))
      .toEqual({ ok: false, reason: 'other_ticket', detail: 'R2X5K7QA' });
    expect(calls).toHaveLength(0);
    expect(newId).not.toHaveBeenCalled();
  });

  it('seat 15 with seatCount 14 → seat_out_of_range with the number, before straightening', async () => {
    const { calls, encode } = fakeEncoder();
    const both = tiltedDetections(H, 0, 15);
    expect(await captureFromPixels(printedPhoto(), context({ seatCount: 14 }), detectWith(both), encode))
      .toEqual({ ok: false, reason: 'seat_out_of_range', detail: '15' });
    expect(await captureFromPixels(printedPhoto(), context({ seatCount: 14 }), detectWith([both[0]]), encode))
      .toEqual({ ok: false, reason: 'seat_out_of_range', detail: '15' });
    expect(calls).toHaveLength(0);
    // 14 is in range.
    expect(capturedOf(await captureFromPixels(printedPhoto(), context({ seatCount: 14 }), detectWith(tiltedDetections(H, 0, 14)), encode)).slip.seat).toBe(14);
  });

  it('a QR that is not Tiza does not count as another ticket', async () => {
    const detections = [...tiltedDetections(H, 0, 3), { text: 'https://example.com', corners: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 9 }] }];
    expect(capturedOf(await captureFromPixels(printedPhoto(), context(), detectWith(detections), fakeEncoder().encode)).slip.seat).toBe(3);
  });

  it('straightening failures pass through as they are, without encoding anything', async () => {
    const { calls, encode } = fakeEncoder();
    const both = tiltedDetections(H, 0, 3);
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([]), encode)).toEqual({ ok: false, reason: 'no_qr', detail: '' });
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([both[0]]), encode)).toEqual({ ok: false, reason: 'one_qr', detail: '' });
    expect(await captureFromPixels(printedPhoto(), context(), detectWith([{ ...both[0], text: 'hola' }]), encode))
      .toEqual({ ok: false, reason: 'bad_payload', detail: '' });
    expect(calls).toHaveLength(0);
  });

  it('a photo without printed boxes → refined: false, all cropFlags true and boxFit in slip, and it is saved anyway', async () => {
    const { slip, images } = capturedOf(await captureFromPixels(blankPhoto(), context(), detectWith(tiltedDetections(H, 0, 3)), fakeEncoder().encode));
    expect(slip.refined).toBe(false);
    expect(slip.cropFlags).toEqual([true, true, true, true, true]);
    expect(slip.boxFit).toEqual(['slip', 'slip', 'slip', 'slip', 'slip']);
    expect(images.boxes).toHaveLength(5);
  });

  it('if the total exceeds MAX_IMAGES_BYTES, it re-encodes everything with 0.15 less quality, never below 0.5', async () => {
    expect(MAX_IMAGES_BYTES).toBe(900_000);
    // 7 images of 150,000 bytes (1,050,000) while the quality is above 0.6; at 0.6 or less, of 100,000 (700,000).
    const { calls, encode } = fakeEncoder((q) => (q > 0.6 ? 150_000 : 100_000));
    const photo = printedPhoto();
    const detections = tiltedDetections(H, 0, 3);
    const { images } = capturedOf(await captureFromPixels(photo, context(), detectWith(detections), encode));
    const expected = rectified(photo, detections);
    const qualitiesOf = (b: PixelBuffer) => calls.filter((c) => dims(c.buf) === dims(b)).map((c) => c.quality);
    expect(qualitiesOf(expected.boxesView)).toEqual([0.85, 0.7, 0.55]);
    expect(qualitiesOf(expected.boxesViewReversed)).toEqual([0.85, 0.7, 0.55]);
    // The 5 crops measure the same: 5 calls per round.
    expect(qualitiesOf(expected.boxes[0])).toEqual([0.9, 0.75, 0.6].flatMap((q) => Array(5).fill(q)));
    // What is saved is the third round.
    expect(images.boxesView[0]).toBe(55);
    expect(images.boxesViewReversed[0]).toBe(55);
    expect(images.boxes.map((b) => [b.length, b[0]])).toEqual(Array(5).fill([100_000, 60]));
  });

  it('an encode that returns 1 MB per image → images_too_large, after lowering the quality down to 0.5', async () => {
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
    // Four rounds of 7 images, none below 0.5.
    expect(calls).toHaveLength(28);
    expect(Math.min(...calls.map((c) => c.quality))).toBe(0.5);
    expect(newId).not.toHaveBeenCalled();
  });
});

describe('captureSlip (browser)', () => {
  beforeEach(() => {
    decoder.fileToPixelBuffer.mockReset();
  });

  it('a 50 MP JPEG is rejected with photo_too_large by its header, without decoding it', async () => {
    const file = new Blob([baselineJpeg(8160, 6120)], { type: 'image/jpeg' });
    expect(await captureSlip(file, context())).toEqual({ ok: false, reason: 'photo_too_large', detail: '8160x6120' });
    expect(decoder.fileToPixelBuffer).not.toHaveBeenCalled();
  });

  it('a 12 MP JPEG passes the header and is decoded; if it cannot be → decode_failed with the message', async () => {
    decoder.fileToPixelBuffer.mockRejectedValue(new Error('the browser cannot decode the image (type: image/jpeg)'));
    const file = new Blob([baselineJpeg(4000, 3000)], { type: 'image/jpeg' });
    expect(await captureSlip(file, context())).toEqual({
      ok: false,
      reason: 'decode_failed',
      detail: 'the browser cannot decode the image (type: image/jpeg)',
    });
    expect(decoder.fileToPixelBuffer).toHaveBeenCalledWith(file);
  });

  it('with no size in the header (another format), the cap is set by fileToPixelBuffer: PhotoTooLargeError → photo_too_large', async () => {
    decoder.fileToPixelBuffer.mockRejectedValue(new PhotoTooLargeError(9000, 6000));
    const file = new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)], { type: 'image/png' });
    expect(await captureSlip(file, context())).toEqual({ ok: false, reason: 'photo_too_large', detail: '9000x6000' });
    expect(decoder.fileToPixelBuffer).toHaveBeenCalledTimes(1);
  });
});
