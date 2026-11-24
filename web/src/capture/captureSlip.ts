import { decodeQr, type QrDetection } from '@tiza/shared';
import type { SlipDoc, SlipImagesDoc } from '../data/schema';
import { detectQrs } from '../imaging/detectQr';
import { MAX_DECODED_PIXELS, PhotoTooLargeError, fileToPixelBuffer, toJpegBlob, type PixelBuffer } from '../imaging/pixelBuffer';
import { rectifyFromDetections, type RectifiedSlip, type RectifyFailure } from '../imaging/rectifySlip';
import { JPEG_HEADER_BYTES, jpegSize } from './jpeg';

/*
 * Capturing a slip: from a photo to the two documents that putCapture saves, the slip and its images. The original
 * photo does not leave here: no document carries it, only the boxes view, the reversed view and the crops.
 */

/**
 * Why a photo was not saved: the rectify failures, as they are, and also `decode_failed` (the browser could not open
 * it), `photo_too_large` (it exceeds MAX_DECODED_PIXELS), `other_ticket`, `seat_out_of_range` and `images_too_large`.
 */
export type CaptureRejection = RectifyFailure | 'decode_failed' | 'photo_too_large' | 'other_ticket' | 'seat_out_of_range' | 'images_too_large';

/**
 * `boxCount`: the ticket's questions. `seatCount`: the class's students. `now`: the time of the capture. `newId`: the
 * id of a new capture. `sample`: captured with "Use sample photos" (task 16).
 */
export interface CaptureContext { ticketId: string; boxCount: number; seatCount: number; deviceId: string; now: number; newId: () => string; sample: boolean }
export interface CapturedSlip { slip: SlipDoc; images: SlipImagesDoc }

/**
 * `detail`, in a rejection: the id of the other ticket (`other_ticket`), the seat number (`seat_out_of_range`), the
 * width by the height of the photo (`photo_too_large`), the bytes of the last attempt (`images_too_large`) or the
 * error's message (`decode_failed`); empty in the rectify failures.
 */
export type CaptureResult = { ok: true; captured: CapturedSlip } | { ok: false; reason: CaptureRejection; detail: string };

/** Image bytes per capture, at most: leaves a margin under SLIP_IMAGES_MAX_BYTES, the document's cap. */
export const MAX_IMAGES_BYTES = 900_000;

type Qualities = { view: number; boxes: number; reversed: number };

/** The JPEG quality of the first round. */
const FIRST: Qualities = { view: 0.85, boxes: 0.9, reversed: 0.85 };
/** How much the quality drops in each round, and the floor. */
const QUALITY_STEP = 0.15;
const MIN_QUALITY = 0.5;

/**
 * The qualities of each round: the first one and then 0.15 less each time, without going below 0.5, up to the round in
 * which all reach 0.5. Rounded to hundredths: 0.85 − 0.15 is 0.7 and not 0.7000000000000001.
 */
function qualityRounds(): Qualities[] {
  const at = (first: number, round: number) => Math.max(MIN_QUALITY, Math.round((first - QUALITY_STEP * round) * 100) / 100);
  const rounds: Qualities[] = [];
  for (let round = 0; ; round++) {
    const q = { view: at(FIRST.view, round), boxes: at(FIRST.boxes, round), reversed: at(FIRST.reversed, round) };
    rounds.push(q);
    if (q.view === MIN_QUALITY && q.boxes === MIN_QUALITY && q.reversed === MIN_QUALITY) return rounds;
  }
}

const QUALITY_ROUNDS = qualityRounds();

type Encoded = Pick<SlipImagesDoc, 'boxesView' | 'boxesViewReversed' | 'boxes'>;

/** The slip's images as JPEG, in the first quality round whose total does not exceed MAX_IMAGES_BYTES. */
async function encodeImages(
  slip: RectifiedSlip,
  encode: (b: PixelBuffer, quality: number) => Promise<Uint8Array>,
): Promise<{ ok: true; images: Encoded } | { ok: false; bytes: number }> {
  let bytes = 0;
  for (const q of QUALITY_ROUNDS) {
    // One at a time: on the phone, each encoding builds its own canvas.
    const boxesView = await encode(slip.boxesView, q.view);
    const boxes: Uint8Array[] = [];
    for (const box of slip.boxes) boxes.push(await encode(box, q.boxes));
    const boxesViewReversed = await encode(slip.boxesViewReversed, q.reversed);
    bytes = boxesView.byteLength + boxesViewReversed.byteLength + boxes.reduce((sum, b) => sum + b.byteLength, 0);
    if (bytes <= MAX_IMAGES_BYTES) return { ok: true, images: { boxesView, boxesViewReversed, boxes } };
  }
  return { ok: false, bytes };
}

/**
 * The capture of an already decoded photo. `detect` and `encode` come from outside: in the browser, detectQrs and JPEG
 * with a canvas (captureSlip); in tests, fakes. In order:
 * 1. Detects the QRs. If any valid payload (`decodeQr`) is from another ticket → `other_ticket`; otherwise, if any has
 *    a number outside 1..seatCount → `seat_out_of_range`. Both, before rectifying.
 * 2. `rectifyFromDetections(photo, detections, boxCount)`; its failures pass through as they are.
 * 3. JPEG: the view at 0.85, the crops at 0.9 and the reversed view at 0.85. If the total exceeds MAX_IMAGES_BYTES,
 *    it re-encodes everything with 0.15 less, without going below 0.5; if it still exceeds at 0.5 →
 *    `images_too_large`.
 * 4. The slip, with a new `captureId` from `newId`, without a claim and with this capture's empty attempt log, and
 *    its images, without a deletion date.
 * An error from `detect` or `encode` is thrown: it is not a problem with the photo.
 */
export async function captureFromPixels(
  photo: PixelBuffer,
  ctx: CaptureContext,
  detect: (p: PixelBuffer) => Promise<QrDetection[]>,
  encode: (b: PixelBuffer, quality: number) => Promise<Uint8Array>,
): Promise<CaptureResult> {
  const detections = await detect(photo);
  const payloads = detections.map((d) => decodeQr(d.text)).filter((p) => p !== null);
  const foreign = payloads.find((p) => p.ticketId !== ctx.ticketId);
  if (foreign) return { ok: false, reason: 'other_ticket', detail: foreign.ticketId };
  const outside = payloads.find((p) => p.seat < 1 || p.seat > ctx.seatCount);
  if (outside) return { ok: false, reason: 'seat_out_of_range', detail: String(outside.seat) };

  const rectified = rectifyFromDetections(photo, detections, ctx.boxCount);
  if (!rectified.ok) return { ok: false, reason: rectified.reason, detail: '' };
  const { slip } = rectified;

  const encoded = await encodeImages(slip, encode);
  if (!encoded.ok) return { ok: false, reason: 'images_too_large', detail: String(encoded.bytes) };

  const captureId = ctx.newId();
  const { ticketId, seat } = slip;
  return {
    ok: true,
    captured: {
      slip: {
        ticketId,
        seat,
        captureId,
        capturedAt: ctx.now,
        capturedBy: ctx.deviceId,
        boxCount: ctx.boxCount,
        refined: slip.refinement?.refined === true,
        cropFlags: slip.cropFlags,
        boxFit: slip.boxFit,
        sample: ctx.sample,
        claim: null,
        attempts: { captureId, log: {}, exhaustedBoxes: [] },
      },
      images: { ticketId, seat, captureId, ...encoded.images, deleteAfter: null },
    },
  };
}

/** JPEG of a buffer, in bytes. Browser only. */
async function encodeJpeg(buf: PixelBuffer, quality: number): Promise<Uint8Array> {
  return new Uint8Array(await (await toJpegBlob(buf, quality)).arrayBuffer());
}

/**
 * The capture of a photo file. Browser only. Before decoding it, it reads the size from the JPEG header
 * (`jpegSize`, over the first JPEG_HEADER_BYTES) and, if it exceeds MAX_DECODED_PIXELS, rejects it with
 * `photo_too_large` without decoding it. Without a size in the header (another format, or one that is not understood),
 * the cap is set by fileToPixelBuffer: its PhotoTooLargeError is also `photo_too_large`, and any other error when
 * decoding, `decode_failed`. Then, captureFromPixels with detectQrs and JPEG with a canvas.
 */
export async function captureSlip(file: Blob, ctx: CaptureContext): Promise<CaptureResult> {
  const size = jpegSize(new Uint8Array(await file.slice(0, JPEG_HEADER_BYTES).arrayBuffer()));
  if (size && size.width * size.height > MAX_DECODED_PIXELS) {
    return { ok: false, reason: 'photo_too_large', detail: `${size.width}x${size.height}` };
  }
  let photo: PixelBuffer;
  try {
    photo = await fileToPixelBuffer(file);
  } catch (error) {
    if (error instanceof PhotoTooLargeError) return { ok: false, reason: 'photo_too_large', detail: `${error.width}x${error.height}` };
    return { ok: false, reason: 'decode_failed', detail: error instanceof Error ? error.message : String(error) };
  }
  return captureFromPixels(photo, ctx, detectQrs, encodeJpeg);
}
