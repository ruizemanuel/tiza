import type { QrDetection } from '@tiza/shared';
import { cropBorderIntrusion, measureBoxEdges } from '../imaging/boxEdges';
import { detectQrs } from '../imaging/detectQr';
import { fileToPixelBuffer, toJpegBlob, type PixelBuffer } from '../imaging/pixelBuffer';
import { rectifyFromDetections, type RectifiedSlip, type RectifyResult } from '../imaging/rectifySlip';
import type { Refinement } from '../imaging/refine';
import { describe } from './benchRecord';
import {
  errorRecord,
  photoRecord,
  refinedRecord,
  versionRecord,
  withFailure,
  type BatchPhoto,
  type BatchStep,
  type RefinedRecord,
  type SlipImages,
  type VersionRecord,
} from './photoBatch';

/** Las imágenes de una foto enderezada, de cada versión, en JPEG. La foto entera no se guarda. */
export interface VersionImages { raw: SlipImages; refined: SlipImages | null }
export interface BatchItem { record: BatchPhoto; images: VersionImages | null }

/** Lo medido sobre una versión: los bordes impresos con su matriz y los lados con borde de cada recorte. Puede lanzar. */
function measureVersion(photo: PixelBuffer, slip: RectifiedSlip, boxCount: number): VersionRecord {
  return versionRecord(slip.slipToImage, measureBoxEdges(photo, slip.slipToImage, boxCount), slip.boxes.map(cropBorderIntrusion));
}

/** Los recortes, la vista y el montaje invertido de una versión, en JPEG. */
async function slipImages({ boxes, boxesView, boxesViewReversed }: RectifiedSlip): Promise<SlipImages> {
  const [crops, view, reversed] = await Promise.all([
    Promise.all(boxes.map((b) => toJpegBlob(b))),
    toJpegBlob(boxesView),
    toJpegBlob(boxesViewReversed),
  ]);
  return { boxes: crops, view, reversed };
}

/**
 * Lee una foto del lote (la del archivo `name`): QR, enderezado con la homografía de los QR (`raw`) y con la refinada
 * con los bordes impresos (`refined`), lo medido sobre cada una (ver measureVersion) y las imágenes que van al modelo
 * (ver READER_IMAGES). Nunca lanza: la excepción de un paso queda en el registro con el paso. Antes de enderezar, el
 * registro guarda lo que se sabía; después, guarda ticket, N.º y escala, y una falla al medir o al refinar no impide
 * armar las imágenes. Lo usan el modo lote de /lab/slip y /lab/set-c.
 */
export async function processPhoto(file: Blob, name: string, boxCount: number): Promise<BatchItem> {
  let photo: PixelBuffer;
  try {
    photo = await fileToPixelBuffer(file);
  } catch (e) {
    return { record: errorRecord(name, 'decode', describe(e)), images: null };
  }
  const size = { width: photo.width, height: photo.height };
  let detections: QrDetection[];
  let detectMs: number;
  try {
    const t0 = performance.now();
    detections = await detectQrs(photo);
    detectMs = performance.now() - t0;
  } catch (e) {
    return { record: errorRecord(name, 'detect', describe(e), size), images: null };
  }
  let result: RectifyResult;
  try {
    result = rectifyFromDetections(photo, detections, boxCount, { refine: false });
  } catch (e) {
    return { record: errorRecord(name, 'rectify', describe(e), { ...size, detectMs, qr: detections }), images: null };
  }
  const read = { photo: name, ...size, detectMs, detections, result };
  if (!result.ok) return { record: photoRecord({ ...read, raw: null, refined: null }), images: null };

  const rawSlip = result.slip;
  let failure: [BatchStep, string] | null = null;
  let raw: VersionRecord;
  try {
    raw = measureVersion(photo, rawSlip, boxCount);
  } catch (e) {
    raw = versionRecord(rawSlip.slipToImage, null, null);
    failure = ['edges', describe(e)];
  }

  let refinedRun: { slip: RectifiedSlip; refinement: Refinement } | null = null;
  try {
    const r = rectifyFromDetections(photo, detections, boxCount, { refine: true });
    if (!r.ok) throw new Error(`con refine no se enderezó: ${r.reason}`);
    if (r.slip.refinement === null) throw new Error('con refine no hay refinado');
    refinedRun = { slip: r.slip, refinement: r.slip.refinement };
  } catch (e) {
    failure = ['refine', describe(e)];
  }
  let refined: RefinedRecord | null = null;
  if (refinedRun) {
    try {
      refined = refinedRecord(refinedRun.refinement, measureVersion(photo, refinedRun.slip, boxCount), refinedRun.slip);
    } catch (e) {
      refined = refinedRecord(refinedRun.refinement, versionRecord(refinedRun.slip.slipToImage, null, null), refinedRun.slip);
      failure = ['refine', describe(e)];
    }
  }

  const record = failure ? withFailure(photoRecord({ ...read, raw, refined }), ...failure) : photoRecord({ ...read, raw, refined });
  try {
    const [rawImages, refinedImages] = await Promise.all([slipImages(rawSlip), refinedRun ? slipImages(refinedRun.slip) : null]);
    return { record, images: { raw: rawImages, refined: refinedImages } };
  } catch (e) {
    return { record: withFailure(record, 'images', describe(e)), images: null };
  }
}
