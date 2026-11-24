import { normalizeAnswer, type AnswerType, type Mat3, type QrDetection } from '@tiza/shared';
import type { BoxEdges, CropIntrusion } from '../imaging/boxEdges';
import type { BoxFit } from '../imaging/boxFit';
import type { RectifiedSlip, RectifyFailure, RectifyResult } from '../imaging/rectifySlip';
import type { RefineFailure, Refinement } from '../imaging/refine';
import type { BenchSlip } from './runBench';

/**
 * R2 limit for the offset of the printed edges, in mm: with a `cropInset` of 1.5 mm and half a stroke of 0.2 mm, it
 * leaves 0.3 mm for blur.
 */
export const R2_MAX_EDGE_OFFSET_MM = 1.0;

/** Why a slip was not straightened, for display. */
export const RECTIFY_REASONS: Record<RectifyFailure, string> = {
  no_qr: 'no QR was detected',
  bad_payload: 'no QR belongs to a Tiza slip',
  one_qr: 'only one QR of the slip is visible',
  multiple_slips: 'there is more than one slip, or a repeated corner',
  bad_geometry: 'the detected corners do not fit the slip layout',
  out_of_frame: 'the boxes area falls outside the photo',
  too_small: 'the photo was taken from too far away (fewer than 5 px per mm)',
};

/** Why a slip was not refined, for display. */
export const REFINE_REASONS: Record<RefineFailure, string> = {
  too_few_vertices: 'fewer than 8 box vertices with both edges measured',
  too_few_boxes: 'vertices in fewer than 3 boxes',
  no_first_boxes: 'no vertex in the first two boxes',
  no_last_boxes: 'no vertex in the last two boxes',
  degenerate: 'the fit has no solution',
};

/**
 * The two versions of each straightened slip: `raw`, with the QR homography; `refined`, with the one refined with the
 * printed edges (if it could not be refined, the QR one). The reading run uses one of the two.
 */
export type Rectification = 'raw' | 'refined';

/**
 * The step at which a photo failed: decoding it, detecting the QR codes, straightening it, measuring the edges and
 * the crops with the QR homography, refining and measuring again, or building the images.
 */
export type BatchStep = 'decode' | 'detect' | 'rectify' | 'edges' | 'refine' | 'images';

const STEP_LABELS: Record<BatchStep, string> = {
  decode: 'decode the photo',
  detect: 'detect the QR codes',
  rectify: 'straighten the slip',
  edges: 'measure the edges',
  refine: 'refine with the printed edges',
  images: 'build the images',
};

/** How the image each reader of the run reads is built, by the end of its identifier (`readerId`). */
export const READER_IMAGES = {
  boxes_view: 'actual view of the straightened slip (boxesView): boxes with their labels and printed borders, in order 1..n',
  boxes_view_reversed: 'montage without labels of the crops in order n..1 (composeMontage), as in set A',
  per_box: 'crop of each box, cropInset 1.5 mm inside the border',
  arbiter: 'crop of the disputed box, cropInset 1.5 mm inside the border',
} as const;

const ANSWER_TYPES: AnswerType[] = ['integer', 'decimal', 'fraction', 'percent', 'choice', 'word'];
const NAME_SEAT = /-([1-9][0-9]?)\.[A-Za-z0-9]+$/;

/**
 * What is measured on a version of the slip: the matrix its crops come from, the printed edges measured with it
 * (`measureBoxEdges`) and, per crop, the sides with a printed edge inside (`cropBorderIntrusion`).
 * `maxEdgeOffsetMm`: `boxEdges.maxAbsMm`, the R2 rule per photo (null if some edge was left without a stroke).
 * `maxMeasuredEdgeOffsetMm`: `boxEdges.maxMeasuredAbsMm`, the worst of the measured edges. `missingEdges`:
 * `boxEdges.missing`. `cropsWithIntrusion`: crops with some side flagged. null: it could not be measured.
 */
export interface VersionRecord {
  slipToImage: Mat3;
  boxEdges: BoxEdges | null;
  maxEdgeOffsetMm: number | null;
  maxMeasuredEdgeOffsetMm: number | null;
  missingEdges: number | null;
  cropIntrusion: CropIntrusion[] | null;
  cropsWithIntrusion: number | null;
}

/**
 * The refined version, with what `refineFromBoxEdges` gave and, per box, what `rectifyFromDetections` gives: where the
 * crop came from (`boxFit`: from its own edges or from the slip) and whether it goes to review (`cropFlags`).
 */
export interface RefinedRecord extends VersionRecord { refinement: Refinement; boxFit: BoxFit[]; cropFlags: boolean[] }

/** What the batch mode saves of each photo, without images. */
export interface BatchPhoto {
  photo: string; // file name
  width: number | null; // of the decoded photo; null if it could not be read
  height: number | null;
  detectMs: number | null;
  qr: QrDetection[]; // text and corners (TL, TR, BR, BL of the symbol, in photo pixels) of each detected QR
  ok: boolean; // the slip was straightened
  reason: RectifyFailure | null; // why it was not straightened
  error: string | null; // the exception of a step; with ok, the slip was straightened and what failed came afterwards
  errorStep: BatchStep | null;
  ticketId: string | null;
  seat: number | null;
  nameSeat: number | null; // seat at the end of the name: <phone>-<light>-<seat>.jpg
  seatMatchesName: boolean | null; // null if it was not straightened or the name has no seat
  scalePxPerMm: number | null;
  residualPx: number | null;
  raw: VersionRecord | null; // QR homography; null if it was not straightened
  refined: RefinedRecord | null; // refined homography; null if it was not straightened or the `refine` step failed
}

/** The seat at the end of the name (`-<1..99>.<ext>`), or null. */
export function seatFromName(name: string): number | null {
  const m = NAME_SEAT.exec(name);
  return m ? Number(m[1]) : null;
}

/** A record without data, with the keys in the order of BatchPhoto: the others overwrite it, and the JSON always comes out the same. */
function emptyRecord(photo: string): BatchPhoto {
  const nameSeat = seatFromName(photo);
  return {
    photo, width: null, height: null, detectMs: null, qr: [], ok: false, reason: null, error: null, errorStep: null,
    ticketId: null, seat: null, nameSeat, seatMatchesName: null, scalePxPerMm: null, residualPx: null, raw: null, refined: null,
  };
}

/** What is measured on a version: `boxEdges` from `measureBoxEdges` and `cropIntrusion` from `cropBorderIntrusion`, or null. */
export function versionRecord(slipToImage: Mat3, boxEdges: BoxEdges | null, cropIntrusion: CropIntrusion[] | null): VersionRecord {
  return {
    slipToImage,
    boxEdges,
    maxEdgeOffsetMm: boxEdges === null ? null : boxEdges.maxAbsMm,
    maxMeasuredEdgeOffsetMm: boxEdges === null ? null : boxEdges.maxMeasuredAbsMm,
    missingEdges: boxEdges === null ? null : boxEdges.missing,
    cropIntrusion,
    cropsWithIntrusion: cropIntrusion === null ? null : cropIntrusion.filter((c) => c.left || c.right || c.top || c.bottom).length,
  };
}

/** The refined version: the refinement result first, then `boxFit` and `cropFlags` of the slip, and what was measured with its matrix. */
export function refinedRecord(
  refinement: Refinement,
  version: VersionRecord,
  { boxFit, cropFlags }: Pick<RectifiedSlip, 'boxFit' | 'cropFlags'>,
): RefinedRecord {
  return { refinement, boxFit, cropFlags, ...version };
}

/** The record of a photo that was read. If the slip was straightened, `raw` and `refined` are its two measured versions. */
export function photoRecord(input: {
  photo: string;
  width: number;
  height: number;
  detectMs: number;
  detections: QrDetection[];
  result: RectifyResult;
  raw: VersionRecord | null;
  refined: RefinedRecord | null;
}): BatchPhoto {
  const { photo, width, height, detectMs, detections, result, raw, refined } = input;
  const read = { ...emptyRecord(photo), width, height, detectMs, qr: detections };
  if (!result.ok) return { ...read, reason: result.reason };
  const { ticketId, seat, scalePxPerMm, residualPx } = result.slip;
  return {
    ...read,
    ok: true,
    ticketId,
    seat,
    seatMatchesName: read.nameSeat === null ? null : read.nameSeat === seat,
    scalePxPerMm,
    residualPx,
    raw,
    refined,
  };
}

/** The record of a photo that failed before being straightened (`decode`, `detect` or `rectify`), with what was known about it. */
export function errorRecord(
  photo: string,
  step: BatchStep,
  message: string,
  known: Partial<Pick<BatchPhoto, 'width' | 'height' | 'detectMs' | 'qr'>> = {},
): BatchPhoto {
  return { ...emptyRecord(photo), ...known, error: message, errorStep: step };
}

/**
 * The record with the failure of a later step (`edges`, `refine` or `images`): keeps ticket, seat, scale and the
 * rest. The last failure stays: `images` comes last, and without images the slip is not read.
 */
export function withFailure(record: BatchPhoto, step: BatchStep, message: string): BatchPhoto {
  return { ...record, error: message, errorStep: step };
}

/** Meets the R2 limit: all edges measured and at no more than R2_MAX_EDGE_OFFSET_MM (an edge without a stroke does not meet it). */
function withinEdgeLimit(v: VersionRecord | null): v is VersionRecord {
  return v !== null && v.maxEdgeOffsetMm !== null && v.maxEdgeOffsetMm <= R2_MAX_EDGE_OFFSET_MM;
}

/**
 * The summary of a version over the straightened photos (`null`: the photo does not have that version): those that
 * meet the R2 limit; with some edge without a stroke; without edge measurement; the total of edges without a stroke;
 * the worst measured edge of all (null if none was measured); with some crop with a printed edge inside; the total of
 * those crops; without the crop check; and those that meet the limit without any crop with an edge.
 */
function versionSummary(versions: (VersionRecord | null)[]) {
  const measured = versions.map((v) => v?.maxMeasuredEdgeOffsetMm ?? null).filter((v) => v !== null);
  return {
    photosWithinEdgeLimit: versions.filter(withinEdgeLimit).length,
    photosWithMissingEdges: versions.filter((v) => (v?.missingEdges ?? 0) > 0).length,
    photosWithoutEdges: versions.filter((v) => v === null || v.boxEdges === null).length,
    missingEdges: versions.reduce((sum, v) => sum + (v?.missingEdges ?? 0), 0),
    worstEdgeOffsetMm: measured.length === 0 ? null : Math.max(...measured),
    photosWithIntrusion: versions.filter((v) => (v?.cropsWithIntrusion ?? 0) > 0).length,
    cropsWithIntrusion: versions.reduce((sum, v) => sum + (v?.cropsWithIntrusion ?? 0), 0),
    photosWithoutIntrusionCheck: versions.filter((v) => v === null || v.cropIntrusion === null).length,
    photosWithinLimitWithoutIntrusion: versions.filter(withinEdgeLimit).filter((v) => v.cropsWithIntrusion === 0).length,
  };
}

/**
 * The batch JSON. `summary`, over the straightened photos: with the seat of the name, and the summary of each version
 * (see versionSummary); the refined one also says how many could be refined, how many crops came from their own edges
 * (`boxFit` `'box'`) and how many go to review (`cropFlags`).
 */
export function batchFile(photos: BatchPhoto[], boxCount: number, createdAt: string) {
  const ok = photos.filter((p) => p.ok);
  return {
    kind: 'slip-batch' as const,
    layoutId: 'T1' as const,
    boxCount,
    createdAt,
    maxEdgeOffsetLimitMm: R2_MAX_EDGE_OFFSET_MM,
    summary: {
      photos: photos.length,
      rectified: ok.length,
      seatMatchesName: ok.filter((p) => p.seatMatchesName === true).length,
      raw: versionSummary(ok.map((p) => p.raw)),
      refined: {
        refinedPhotos: ok.filter((p) => p.refined?.refinement.refined === true).length,
        boxesWithBoxFit: ok.reduce((sum, p) => sum + (p.refined?.boxFit.filter((f) => f === 'box').length ?? 0), 0),
        boxesWithCropFlags: ok.reduce((sum, p) => sum + (p.refined?.cropFlags.filter((f) => f).length ?? 0), 0),
        ...versionSummary(ok.map((p) => p.refined)),
      },
    },
    photos,
  };
}

/**
 * `eval/sets/R2/expected.json`, or the set B protocol with `expectedFromProtocol`: there each box carries the part of
 * its slip (`split`: `medir` or `ajuste`) and, if it has one, its note (`note: 'no_letter'`, a choice without a letter).
 */
export interface ExpectedFile {
  ticketId: string;
  boxes: { id: string; seat: number; n: number; expected: string; type: string; split?: string; note?: string }[];
}
export interface ExpectedBox { id: string; expected: string; type: AnswerType; split?: string; note?: string }

/** A choice without a letter holds something that is not A to D: what is expected does not normalize, on purpose. */
const NO_LETTER = 'no_letter';

/**
 * The problems of the file: a type the reader does not handle, or an answer that normalizes to neither a value nor
 * blank (except in a choice without a letter).
 */
export function expectedProblems(file: ExpectedFile): string[] {
  const problems: string[] = [];
  for (const b of file.boxes) {
    if (!ANSWER_TYPES.includes(b.type as AnswerType)) problems.push(`${b.id}: the type ${b.type} is not one the reader handles`);
    else if (b.note !== NO_LETTER && normalizeAnswer(b.type as AnswerType, b.expected).kind === 'invalid') {
      problems.push(`${b.id}: "${b.expected}" does not normalize`);
    }
  }
  return problems;
}

/** The expected boxes of a slip, in box order, or why it cannot be read against the file. */
export function expectedBoxes(file: ExpectedFile, ticketId: string, seat: number, boxCount: number):
  { ok: true; boxes: ExpectedBox[] } | { ok: false; reason: string } {
  if (ticketId !== file.ticketId) return { ok: false, reason: `ticket ${ticketId} is not the one in expected.json (${file.ticketId})` };
  const boxes = file.boxes.filter((b) => b.seat === seat).sort((a, b) => a.n - b.n);
  if (boxes.length === 0) return { ok: false, reason: `expected.json has no seat ${seat}` };
  if (boxes.length !== boxCount || boxes.some((b, k) => b.n !== k + 1)) {
    return { ok: false, reason: `expected.json has ${boxes.length} boxes for seat ${seat} and the slip was straightened with ${boxCount}` };
  }
  return {
    ok: true,
    boxes: boxes.map((b) => ({
      id: b.id,
      expected: b.expected,
      type: b.type as AnswerType,
      ...(b.split === undefined ? {} : { split: b.split }),
      ...(b.note === undefined ? {} : { note: b.note }),
    })),
  };
}

/**
 * `refined`: the crops that are read come from the refined homography (otherwise, from the QR one). `cropFlags`: per
 * box, whether its crop goes to review because of a printed edge (see planRun).
 */
export interface PlannedSlip { photo: string; seat: number; boxes: ExpectedBox[]; refined: boolean; cropFlags: boolean[] }

/** For display: "failed to <step>: <message>". */
export function failureText(p: BatchPhoto): string | null {
  return p.error === null || p.errorStep === null ? null : `failed to ${STEP_LABELS[p.errorStep]}: ${p.error}`;
}

/**
 * The slips to read with version `version`: the straightened photos, with their images and that version, whose ticket
 * and seat are in the file, in batch order. A failure to measure the edges does not prevent reading; without the
 * refined version (the `refine` step failed), the photo is read only with `raw`. The others go to `skipped` with
 * their reason: no photo is skipped silently. The review flags of each slip (`cropFlags`), as in the product: with
 * `refined`, those of the refined record (rectifySlip already sets them all if the slip was not refined); with `raw`,
 * all of them.
 */
export function planRun(photos: BatchPhoto[], file: ExpectedFile, boxCount: number, version: Rectification):
  { slips: PlannedSlip[]; skipped: { photo: string; reason: string }[] } {
  const slips: PlannedSlip[] = [];
  const skipped: { photo: string; reason: string }[] = [];
  for (const p of photos) {
    const failure = failureText(p);
    if (failure !== null && (!p.ok || p.errorStep === 'images')) skipped.push({ photo: p.photo, reason: failure });
    else if (!p.ok || p.ticketId === null || p.seat === null) skipped.push({ photo: p.photo, reason: `not straightened: ${p.reason}` });
    else if (version === 'refined' && p.refined === null) skipped.push({ photo: p.photo, reason: failure ?? 'without the refined version' });
    else {
      const match = expectedBoxes(file, p.ticketId, p.seat, boxCount);
      const refined = version === 'refined' && p.refined?.refinement.refined === true;
      if (match.ok) {
        const cropFlags = version === 'refined' && p.refined ? [...p.refined.cropFlags] : match.boxes.map(() => true);
        slips.push({ photo: p.photo, seat: p.seat, boxes: match.boxes, refined, cropFlags });
      } else skipped.push({ photo: p.photo, reason: match.reason });
    }
  }
  return { slips, skipped };
}

/** The images of a straightened slip, as JPEG: the crops in order, the real view and the reversed montage. */
export interface SlipImages { boxes: Blob[]; view: Blob; reversed: Blob }

/** The slip for `runBench`: sheet = photo name, one slip per photo. Throws if the crops are not one per box. */
export function toBenchSlip(slip: PlannedSlip, images: SlipImages): BenchSlip {
  if (images.boxes.length !== slip.boxes.length) {
    throw new RangeError(`${slip.photo}: ${images.boxes.length} crops for ${slip.boxes.length} boxes`);
  }
  return {
    sheet: slip.photo,
    index: 1,
    boxes: slip.boxes,
    cropFlags: slip.cropFlags,
    toRead: {
      boxes: slip.boxes.map((b, k) => ({ n: k + 1, type: b.type, image: images.boxes[k] })),
      boxesView: images.view,
      boxesViewReversed: images.reversed,
      language: 'es',
    },
  };
}
