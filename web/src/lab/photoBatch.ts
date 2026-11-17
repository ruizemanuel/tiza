import { normalizeAnswer, type AnswerType, type Mat3, type QrDetection } from '@tiza/shared';
import type { BoxEdges } from '../imaging/boxEdges';
import type { RectifyFailure, RectifyResult } from '../imaging/rectifySlip';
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

/** El paso en que falló una foto: decodificarla, detectar los QR, enderezarla, medir los bordes o armar las imágenes. */
export type BatchStep = 'decode' | 'detect' | 'rectify' | 'edges' | 'images';

const STEP_LABELS: Record<BatchStep, string> = {
  decode: 'decodificar la foto',
  detect: 'detectar los QR',
  rectify: 'enderezar la tira',
  edges: 'medir los bordes',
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
  slipToImage: Mat3 | null;
  boxEdges: BoxEdges | null;
  maxEdgeOffsetMm: number | null; // `boxEdges.maxAbsMm`, la regla de R2 por foto: null si algún borde quedó sin trazo
  maxMeasuredEdgeOffsetMm: number | null; // `boxEdges.maxMeasuredAbsMm`: el peor de los bordes medidos
  missingEdges: number | null; // `boxEdges.missing`; null si no se midieron los bordes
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
    ticketId: null, seat: null, nameSeat, seatMatchesName: null, scalePxPerMm: null, residualPx: null, slipToImage: null,
    boxEdges: null, maxEdgeOffsetMm: null, maxMeasuredEdgeOffsetMm: null, missingEdges: null,
  };
}

/** El registro de una foto leída. `boxEdges` es el de `measureBoxEdges` si la tira se enderezó y se midió. */
export function photoRecord(input: {
  photo: string;
  width: number;
  height: number;
  detectMs: number;
  detections: QrDetection[];
  result: RectifyResult;
  boxEdges: BoxEdges | null;
}): BatchPhoto {
  const { photo, width, height, detectMs, detections, result, boxEdges } = input;
  const read = { ...emptyRecord(photo), width, height, detectMs, qr: detections };
  if (!result.ok) return { ...read, reason: result.reason };
  const { ticketId, seat, scalePxPerMm, residualPx, slipToImage } = result.slip;
  return {
    ...read,
    ok: true,
    ticketId,
    seat,
    seatMatchesName: read.nameSeat === null ? null : read.nameSeat === seat,
    scalePxPerMm,
    residualPx,
    slipToImage,
    boxEdges,
    maxEdgeOffsetMm: boxEdges === null ? null : boxEdges.maxAbsMm,
    maxMeasuredEdgeOffsetMm: boxEdges === null ? null : boxEdges.maxMeasuredAbsMm,
    missingEdges: boxEdges === null ? null : boxEdges.missing,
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

/** El registro con la falla de un paso posterior (`edges` o `images`): conserva ticket, N.º, escala y lo demás. */
export function withFailure(record: BatchPhoto, step: BatchStep, message: string): BatchPhoto {
  return { ...record, error: message, errorStep: step };
}

/**
 * El JSON del lote. `summary`, sobre las fotos enderezadas: con el N.º del nombre; que cumplen el tope de R2 (todos
 * los bordes medidos y a no más de R2_MAX_EDGE_OFFSET_MM: un borde sin trazo no cumple); con algún borde sin trazo;
 * sin medición de bordes (falló el paso); el total de bordes sin trazo; y el peor borde medido de todas (null si no
 * se midió ninguno).
 */
export function batchFile(photos: BatchPhoto[], boxCount: number, createdAt: string) {
  const ok = photos.filter((p) => p.ok);
  const measured = ok.map((p) => p.maxMeasuredEdgeOffsetMm).filter((v) => v !== null);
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
      photosWithinEdgeLimit: ok.filter((p) => p.maxEdgeOffsetMm !== null && p.maxEdgeOffsetMm <= R2_MAX_EDGE_OFFSET_MM).length,
      photosWithMissingEdges: ok.filter((p) => (p.missingEdges ?? 0) > 0).length,
      photosWithoutEdges: ok.filter((p) => p.boxEdges === null).length,
      missingEdges: ok.reduce((sum, p) => sum + (p.missingEdges ?? 0), 0),
      worstEdgeOffsetMm: measured.length === 0 ? null : Math.max(...measured),
    },
    photos,
  };
}

/** `eval/sets/R2/expected.json`. */
export interface ExpectedFile {
  ticketId: string;
  boxes: { id: string; seat: number; n: number; expected: string; type: string }[];
}
export interface ExpectedBox { id: string; expected: string; type: AnswerType }

/** Los problemas del archivo: un tipo que el lector no maneja, o una respuesta que no normaliza a valor ni a blanco. */
export function expectedProblems(file: ExpectedFile): string[] {
  const problems: string[] = [];
  for (const b of file.boxes) {
    if (!ANSWER_TYPES.includes(b.type as AnswerType)) problems.push(`${b.id}: el tipo ${b.type} no es del lector`);
    else if (normalizeAnswer(b.type as AnswerType, b.expected).kind === 'invalid') problems.push(`${b.id}: «${b.expected}» no normaliza`);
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
  return { ok: true, boxes: boxes.map((b) => ({ id: b.id, expected: b.expected, type: b.type as AnswerType })) };
}

export interface PlannedSlip { photo: string; seat: number; boxes: ExpectedBox[] }

/** Para mostrar: «falló <paso>: <mensaje>». */
export function failureText(p: BatchPhoto): string | null {
  return p.error === null || p.errorStep === null ? null : `falló ${STEP_LABELS[p.errorStep]}: ${p.error}`;
}

/**
 * Las tiras a leer: las fotos enderezadas, con sus imágenes, cuyo ticket y N.º están en el archivo, en el orden del
 * lote. Una falla al medir los bordes no impide leer. Las demás van a `skipped` con su motivo: ninguna foto se saltea
 * en silencio.
 */
export function planRun(photos: BatchPhoto[], file: ExpectedFile, boxCount: number):
  { slips: PlannedSlip[]; skipped: { photo: string; reason: string }[] } {
  const slips: PlannedSlip[] = [];
  const skipped: { photo: string; reason: string }[] = [];
  for (const p of photos) {
    const failure = failureText(p);
    if (failure !== null && (!p.ok || p.errorStep === 'images')) skipped.push({ photo: p.photo, reason: failure });
    else if (!p.ok || p.ticketId === null || p.seat === null) skipped.push({ photo: p.photo, reason: `no se enderezó: ${p.reason}` });
    else {
      const match = expectedBoxes(file, p.ticketId, p.seat, boxCount);
      if (match.ok) slips.push({ photo: p.photo, seat: p.seat, boxes: match.boxes });
      else skipped.push({ photo: p.photo, reason: match.reason });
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
    toRead: {
      boxes: slip.boxes.map((b, k) => ({ n: k + 1, type: b.type, image: images.boxes[k] })),
      boxesView: images.view,
      boxesViewReversed: images.reversed,
      language: 'es',
    },
  };
}
