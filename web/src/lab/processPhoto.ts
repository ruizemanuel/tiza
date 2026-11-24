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

/** The images of a straightened photo, of each version, as JPEG. The whole photo is not saved. */
export interface VersionImages { raw: SlipImages; refined: SlipImages | null }
export interface BatchItem { record: BatchPhoto; images: VersionImages | null }

/** What is measured on a version: the printed edges with its matrix and the sides with a border of each crop. May throw. */
function measureVersion(photo: PixelBuffer, slip: RectifiedSlip, boxCount: number): VersionRecord {
  return versionRecord(slip.slipToImage, measureBoxEdges(photo, slip.slipToImage, boxCount), slip.boxes.map(cropBorderIntrusion));
}

/** The crops, the view and the reversed montage of a version, as JPEG. */
async function slipImages({ boxes, boxesView, boxesViewReversed }: RectifiedSlip): Promise<SlipImages> {
  const [crops, view, reversed] = await Promise.all([
    Promise.all(boxes.map((b) => toJpegBlob(b))),
    toJpegBlob(boxesView),
    toJpegBlob(boxesViewReversed),
  ]);
  return { boxes: crops, view, reversed };
}

/**
 * Reads a photo of the batch (the one in the file `name`): QR, straightening with the QR homography (`raw`) and with the
 * one refined with the printed edges (`refined`), what is measured on each (see measureVersion) and the images that go
 * to the model (see READER_IMAGES). Never throws: the exception of a step stays in the record with the step. Before
 * straightening, the record keeps what was known; after, it keeps ticket, seat and scale, and a failure to measure or
 * to refine does not prevent building the images. Used by the batch mode of /lab/slip and /lab/set-c.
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
    if (!r.ok) throw new Error(`it was not straightened with refine: ${r.reason}`);
    if (r.slip.refinement === null) throw new Error('with refine there is no refinement');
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
