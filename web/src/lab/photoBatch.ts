import { normalizeAnswer, type AnswerType, type Mat3, type QrDetection } from '@tiza/shared';
import type { BoxEdges, CropIntrusion } from '../imaging/boxEdges';
import type { BoxFit } from '../imaging/boxFit';
import type { RectifiedSlip, RectifyFailure, RectifyResult } from '../imaging/rectifySlip';
import type { RefineFailure, Refinement } from '../imaging/refine';
import type { BenchSlip } from './runBench';

/**
 * Tope de R2 para el corrimiento de los bordes impresos, en mm: con `cropInset` de 1,5 mm y medio trazo de 0,2 mm,
 * deja 0,3 mm para el desenfoque.
 */
export const R2_MAX_EDGE_OFFSET_MM = 1.0;

/** Por qué no se enderezó una tira, para mostrar. */
export const RECTIFY_REASONS: Record<RectifyFailure, string> = {
  no_qr: 'no se detectó ningún QR',
  bad_payload: 'ningún QR es de una tira de Tiza',
  one_qr: 'se ve un solo QR de la tira',
  multiple_slips: 'hay más de una tira, o una esquina repetida',
  bad_geometry: 'las esquinas detectadas no encajan con el diseño de la tira',
  out_of_frame: 'la zona de casilleros se sale de la foto',
  too_small: 'la foto está tomada de muy lejos (menos de 5 px por mm)',
};

/** Por qué no se refinó una tira, para mostrar. */
export const REFINE_REASONS: Record<RefineFailure, string> = {
  too_few_vertices: 'menos de 8 vértices de casillero con sus dos bordes medidos',
  too_few_boxes: 'vértices en menos de 3 casilleros',
  no_first_boxes: 'ningún vértice en los dos primeros casilleros',
  no_last_boxes: 'ningún vértice en los dos últimos casilleros',
  degenerate: 'el ajuste no tiene solución',
};

/**
 * Las dos versiones de cada tira enderezada: `raw`, con la homografía de los QR; `refined`, con la refinada con los
 * bordes impresos (si no se pudo refinar, la de los QR). La corrida de lectura usa una de las dos.
 */
export type Rectification = 'raw' | 'refined';

/**
 * El paso en que falló una foto: decodificarla, detectar los QR, enderezarla, medir los bordes y los recortes con la
 * homografía de los QR, refinar y volver a medir, o armar las imágenes.
 */
export type BatchStep = 'decode' | 'detect' | 'rectify' | 'edges' | 'refine' | 'images';

const STEP_LABELS: Record<BatchStep, string> = {
  decode: 'decodificar la foto',
  detect: 'detectar los QR',
  rectify: 'enderezar la tira',
  edges: 'medir los bordes',
  refine: 'refinar con los bordes impresos',
  images: 'armar las imágenes',
};

/** Cómo se arma la imagen que lee cada lector de la corrida, por el final de su identificador (`readerId`). */
export const READER_IMAGES = {
  boxes_view: 'vista real de la tira enderezada (boxesView): casilleros con sus rótulos y bordes impresos, en orden 1..n',
  boxes_view_reversed: 'montaje sin rótulos de los recortes en orden n..1 (composeMontage), como en el conjunto A',
  per_box: 'recorte de cada casillero, cropInset 1,5 mm hacia adentro del borde',
  arbiter: 'recorte del casillero en disputa, cropInset 1,5 mm hacia adentro del borde',
} as const;

const ANSWER_TYPES: AnswerType[] = ['integer', 'decimal', 'fraction', 'percent', 'choice', 'word'];
const NAME_SEAT = /-([1-9][0-9]?)\.[A-Za-z0-9]+$/;

/**
 * Lo medido sobre una versión de la tira: la matriz de la que salen sus recortes, los bordes impresos medidos con ella
 * (`measureBoxEdges`) y, por recorte, los lados con un borde impreso adentro (`cropBorderIntrusion`).
 * `maxEdgeOffsetMm`: `boxEdges.maxAbsMm`, la regla de R2 por foto (null si algún borde quedó sin trazo).
 * `maxMeasuredEdgeOffsetMm`: `boxEdges.maxMeasuredAbsMm`, el peor de los bordes medidos. `missingEdges`:
 * `boxEdges.missing`. `cropsWithIntrusion`: recortes con algún lado marcado. null: no se pudo medir.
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
 * La versión refinada, con lo que dio `refineFromBoxEdges` y, por casillero, lo que da `rectifyFromDetections`: de dónde
 * salió el recorte (`boxFit`: por sus bordes o por la tira) y si va a revisión (`cropFlags`).
 */
export interface RefinedRecord extends VersionRecord { refinement: Refinement; boxFit: BoxFit[]; cropFlags: boolean[] }

/** Lo que el modo lote guarda de cada foto, sin imágenes. */
export interface BatchPhoto {
  photo: string; // nombre del archivo
  width: number | null; // de la foto decodificada; null si no se pudo leer
  height: number | null;
  detectMs: number | null;
  qr: QrDetection[]; // texto y esquinas (TL, TR, BR, BL del símbolo, en píxeles de la foto) de cada QR detectado
  ok: boolean; // la tira se enderezó
  reason: RectifyFailure | null; // por qué no se enderezó
  error: string | null; // la excepción de un paso; con ok, la tira se enderezó y lo que falló vino después
  errorStep: BatchStep | null;
  ticketId: string | null;
  seat: number | null;
  nameSeat: number | null; // N.º al final del nombre: <telefono>-<luz>-<numero>.jpg
  seatMatchesName: boolean | null; // null si no se enderezó o el nombre no trae N.º
  scalePxPerMm: number | null;
  residualPx: number | null;
  raw: VersionRecord | null; // homografía de los QR; null si no se enderezó
  refined: RefinedRecord | null; // homografía refinada; null si no se enderezó o falló el paso `refine`
}

/** El N.º del final del nombre (`-<1..99>.<ext>`), o null. */
export function seatFromName(name: string): number | null {
  const m = NAME_SEAT.exec(name);
  return m ? Number(m[1]) : null;
}

/** Un registro sin datos, con las claves en el orden de BatchPhoto: los demás lo pisan, y el JSON sale siempre igual. */
function emptyRecord(photo: string): BatchPhoto {
  const nameSeat = seatFromName(photo);
  return {
    photo, width: null, height: null, detectMs: null, qr: [], ok: false, reason: null, error: null, errorStep: null,
    ticketId: null, seat: null, nameSeat, seatMatchesName: null, scalePxPerMm: null, residualPx: null, raw: null, refined: null,
  };
}

/** Lo medido sobre una versión: `boxEdges` de `measureBoxEdges` y `cropIntrusion` de `cropBorderIntrusion`, o null. */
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

/** La versión refinada: el resultado del refinado primero, después `boxFit` y `cropFlags` de la tira, y lo medido con su matriz. */
export function refinedRecord(
  refinement: Refinement,
  version: VersionRecord,
  { boxFit, cropFlags }: Pick<RectifiedSlip, 'boxFit' | 'cropFlags'>,
): RefinedRecord {
  return { refinement, boxFit, cropFlags, ...version };
}

/** El registro de una foto leída. Si la tira se enderezó, `raw` y `refined` son sus dos versiones medidas. */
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

/** El registro de una foto que falló antes de enderezarse (`decode`, `detect` o `rectify`), con lo que se sabía de ella. */
export function errorRecord(
  photo: string,
  step: BatchStep,
  message: string,
  known: Partial<Pick<BatchPhoto, 'width' | 'height' | 'detectMs' | 'qr'>> = {},
): BatchPhoto {
  return { ...emptyRecord(photo), ...known, error: message, errorStep: step };
}

/**
 * El registro con la falla de un paso posterior (`edges`, `refine` o `images`): conserva ticket, N.º, escala y lo
 * demás. Queda la última falla: `images` va último, y sin imágenes la tira no se lee.
 */
export function withFailure(record: BatchPhoto, step: BatchStep, message: string): BatchPhoto {
  return { ...record, error: message, errorStep: step };
}

/** Cumple el tope de R2: todos los bordes medidos y a no más de R2_MAX_EDGE_OFFSET_MM (un borde sin trazo no cumple). */
function withinEdgeLimit(v: VersionRecord | null): v is VersionRecord {
  return v !== null && v.maxEdgeOffsetMm !== null && v.maxEdgeOffsetMm <= R2_MAX_EDGE_OFFSET_MM;
}

/**
 * El resumen de una versión sobre las fotos enderezadas (`null`: la foto no tiene esa versión): que cumplen el tope de
 * R2; con algún borde sin trazo; sin medición de bordes; el total de bordes sin trazo; el peor borde medido de todas
 * (null si no se midió ninguno); con algún recorte con borde impreso adentro; el total de esos recortes; sin el control
 * de los recortes; y que cumplen el tope sin ningún recorte con borde.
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
 * El JSON del lote. `summary`, sobre las fotos enderezadas: con el N.º del nombre, y el resumen de cada versión (ver
 * versionSummary); el de la refinada dice además cuántas se pudieron refinar, cuántos recortes salieron por sus bordes
 * (`boxFit` `'box'`) y cuántos van a revisión (`cropFlags`).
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
 * `eval/sets/R2/expected.json`, o el protocolo del conjunto B con `expectedFromProtocol`: ahí cada casillero trae la
 * parte de su tira (`split`: `medir` o `ajuste`) y, si tiene, su nota (`note: 'no_letter'`, una opción sin letra).
 */
export interface ExpectedFile {
  ticketId: string;
  boxes: { id: string; seat: number; n: number; expected: string; type: string; split?: string; note?: string }[];
}
export interface ExpectedBox { id: string; expected: string; type: AnswerType; split?: string; note?: string }

/** Una opción sin letra lleva algo que no es A a D: lo esperado no normaliza a propósito. */
const NO_LETTER = 'no_letter';

/**
 * Los problemas del archivo: un tipo que el lector no maneja, o una respuesta que no normaliza a valor ni a blanco
 * (salvo en una opción sin letra).
 */
export function expectedProblems(file: ExpectedFile): string[] {
  const problems: string[] = [];
  for (const b of file.boxes) {
    if (!ANSWER_TYPES.includes(b.type as AnswerType)) problems.push(`${b.id}: el tipo ${b.type} no es del lector`);
    else if (b.note !== NO_LETTER && normalizeAnswer(b.type as AnswerType, b.expected).kind === 'invalid') {
      problems.push(`${b.id}: «${b.expected}» no normaliza`);
    }
  }
  return problems;
}

/** Los casilleros esperados de una tira, en orden de casillero, o por qué no se puede leer contra el archivo. */
export function expectedBoxes(file: ExpectedFile, ticketId: string, seat: number, boxCount: number):
  { ok: true; boxes: ExpectedBox[] } | { ok: false; reason: string } {
  if (ticketId !== file.ticketId) return { ok: false, reason: `el ticket ${ticketId} no es el de expected.json (${file.ticketId})` };
  const boxes = file.boxes.filter((b) => b.seat === seat).sort((a, b) => a.n - b.n);
  if (boxes.length === 0) return { ok: false, reason: `expected.json no tiene el N.º ${seat}` };
  if (boxes.length !== boxCount || boxes.some((b, k) => b.n !== k + 1)) {
    return { ok: false, reason: `expected.json tiene ${boxes.length} casilleros para el N.º ${seat} y la tira se enderezó con ${boxCount}` };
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
 * `refined`: los recortes que se leen salen de la homografía refinada (si no, de la de los QR). `cropFlags`: por
 * casillero, si su recorte va a revisión por un borde impreso (ver planRun).
 */
export interface PlannedSlip { photo: string; seat: number; boxes: ExpectedBox[]; refined: boolean; cropFlags: boolean[] }

/** Para mostrar: «falló <paso>: <mensaje>». */
export function failureText(p: BatchPhoto): string | null {
  return p.error === null || p.errorStep === null ? null : `falló ${STEP_LABELS[p.errorStep]}: ${p.error}`;
}

/**
 * Las tiras a leer con la versión `version`: las fotos enderezadas, con sus imágenes y esa versión, cuyo ticket y N.º
 * están en el archivo, en el orden del lote. Una falla al medir los bordes no impide leer; sin la versión refinada
 * (falló el paso `refine`), la foto se lee solo con `raw`. Las demás van a `skipped` con su motivo: ninguna foto se
 * saltea en silencio. Las marcas de revisión de cada tira (`cropFlags`), como en el producto: con `refined`, las del
 * registro refinado (rectifySlip ya las pone todas si la tira no se refinó); con `raw`, todas.
 */
export function planRun(photos: BatchPhoto[], file: ExpectedFile, boxCount: number, version: Rectification):
  { slips: PlannedSlip[]; skipped: { photo: string; reason: string }[] } {
  const slips: PlannedSlip[] = [];
  const skipped: { photo: string; reason: string }[] = [];
  for (const p of photos) {
    const failure = failureText(p);
    if (failure !== null && (!p.ok || p.errorStep === 'images')) skipped.push({ photo: p.photo, reason: failure });
    else if (!p.ok || p.ticketId === null || p.seat === null) skipped.push({ photo: p.photo, reason: `no se enderezó: ${p.reason}` });
    else if (version === 'refined' && p.refined === null) skipped.push({ photo: p.photo, reason: failure ?? 'sin la versión refinada' });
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

/** Las imágenes de una tira enderezada, en JPEG: los recortes en orden, la vista real y el montaje invertido. */
export interface SlipImages { boxes: Blob[]; view: Blob; reversed: Blob }

/** La tira para `runBench`: hoja = nombre de la foto, una tira por foto. Lanza si los recortes no son uno por casillero. */
export function toBenchSlip(slip: PlannedSlip, images: SlipImages): BenchSlip {
  if (images.boxes.length !== slip.boxes.length) {
    throw new RangeError(`${slip.photo}: ${images.boxes.length} recortes para ${slip.boxes.length} casilleros`);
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
