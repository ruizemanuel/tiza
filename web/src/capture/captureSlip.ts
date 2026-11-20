import { decodeQr, type QrDetection } from '@tiza/shared';
import type { SlipDoc, SlipImagesDoc } from '../data/schema';
import { detectQrs } from '../imaging/detectQr';
import { MAX_DECODED_PIXELS, PhotoTooLargeError, fileToPixelBuffer, toJpegBlob, type PixelBuffer } from '../imaging/pixelBuffer';
import { rectifyFromDetections, type RectifiedSlip, type RectifyFailure } from '../imaging/rectifySlip';
import { JPEG_HEADER_BYTES, jpegSize } from './jpeg';

/*
 * Capturar una tira: de una foto a los dos documentos que guarda putCapture, la tira y sus imágenes. La foto original
 * no sale de acá: ningún documento la lleva, solo la vista de casilleros, la vista invertida y los recortes.
 */

/**
 * Por qué no se guardó una foto: las fallas de enderezar, tal cual, y además `decode_failed` (el navegador no pudo
 * abrirla), `photo_too_large` (pasa de MAX_DECODED_PIXELS), `other_ticket`, `seat_out_of_range` e `images_too_large`.
 */
export type CaptureRejection = RectifyFailure | 'decode_failed' | 'photo_too_large' | 'other_ticket' | 'seat_out_of_range' | 'images_too_large';

/**
 * `boxCount`: las preguntas del ticket. `seatCount`: los alumnos del curso. `now`: la hora de la captura. `newId`: el id
 * de una captura nueva. `sample`: capturada con "Usar fotos de ejemplo" (tarea 16).
 */
export interface CaptureContext { ticketId: string; boxCount: number; seatCount: number; deviceId: string; now: number; newId: () => string; sample: boolean }
export interface CapturedSlip { slip: SlipDoc; images: SlipImagesDoc }

/**
 * `detail`, en un rechazo: el id del otro ticket (`other_ticket`), el número de lista (`seat_out_of_range`), el ancho
 * por el alto de la foto (`photo_too_large`), los bytes del último intento (`images_too_large`) o el mensaje del error
 * (`decode_failed`); vacío en las fallas de enderezar.
 */
export type CaptureResult = { ok: true; captured: CapturedSlip } | { ok: false; reason: CaptureRejection; detail: string };

/** Bytes de imagen por captura, como mucho: deja margen bajo SLIP_IMAGES_MAX_BYTES, el tope del documento. */
export const MAX_IMAGES_BYTES = 900_000;

type Qualities = { view: number; boxes: number; reversed: number };

/** La calidad JPEG de la primera ronda. */
const FIRST: Qualities = { view: 0.85, boxes: 0.9, reversed: 0.85 };
/** Lo que baja la calidad en cada ronda, y el piso. */
const QUALITY_STEP = 0.15;
const MIN_QUALITY = 0.5;

/**
 * Las calidades de cada ronda: la primera y después 0,15 menos cada vez, sin bajar de 0,5, hasta la ronda en que todas
 * llegan a 0,5. Redondeadas a centésimos: 0,85 − 0,15 es 0,7 y no 0,7000000000000001.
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

/** Las imágenes de la tira en JPEG, en la primera ronda de calidad cuyo total no pasa de MAX_IMAGES_BYTES. */
async function encodeImages(
  slip: RectifiedSlip,
  encode: (b: PixelBuffer, quality: number) => Promise<Uint8Array>,
): Promise<{ ok: true; images: Encoded } | { ok: false; bytes: number }> {
  let bytes = 0;
  for (const q of QUALITY_ROUNDS) {
    // De a una: en el teléfono, cada codificación arma su propio lienzo.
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
 * La captura de una foto ya decodificada. `detect` y `encode` vienen de afuera: en el navegador, detectQrs y JPEG con
 * un lienzo (captureSlip); en las pruebas, falsos. En orden:
 * 1. Detecta los QR. Si alguna carga válida (`decodeQr`) es de otro ticket → `other_ticket`; si no, si alguna tiene un
 *    número fuera de 1..seatCount → `seat_out_of_range`. Las dos, antes de enderezar.
 * 2. `rectifyFromDetections(photo, detecciones, boxCount)`; sus fallas pasan tal cual.
 * 3. JPEG: la vista con 0,85, los recortes con 0,9 y la vista invertida con 0,85. Si el total pasa de
 *    MAX_IMAGES_BYTES, recodifica todo con 0,15 menos, sin bajar de 0,5; si con 0,5 sigue pasando → `images_too_large`.
 * 4. La tira, con un `captureId` nuevo de `newId`, sin reclamo y con el registro de intentos vacío de esta captura, y
 *    sus imágenes, sin fecha de borrado.
 * Un error de `detect` o de `encode` se lanza: no es un problema de la foto.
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

/** JPEG de un búfer, en bytes. Solo navegador. */
async function encodeJpeg(buf: PixelBuffer, quality: number): Promise<Uint8Array> {
  return new Uint8Array(await (await toJpegBlob(buf, quality)).arrayBuffer());
}

/**
 * La captura de un archivo de foto. Solo navegador. Antes de decodificarla lee el tamaño del encabezado JPEG
 * (`jpegSize`, sobre los primeros JPEG_HEADER_BYTES) y, si pasa de MAX_DECODED_PIXELS, la rechaza con
 * `photo_too_large` sin decodificarla. Sin tamaño en el encabezado (otro formato, o uno que no se entiende), el tope lo
 * pone fileToPixelBuffer: su PhotoTooLargeError también es `photo_too_large`, y cualquier otro error al decodificar,
 * `decode_failed`. Después, captureFromPixels con detectQrs y JPEG con un lienzo.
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
