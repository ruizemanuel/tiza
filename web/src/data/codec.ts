import { Bytes } from 'firebase/firestore';
import type { DocumentData } from 'firebase/firestore';
import type { Misconception } from '@tiza/shared';
import { slipId } from './schema';
import type { ClassDoc, NoteDoc, SlipDoc, SlipImagesDoc, UsageDoc } from './schema';

/*
 * Funciones puras sobre los documentos: la conversión Uint8Array ↔ Bytes (el SDK acepta bytes solo como `Bytes`; el
 * resto de la app solo ve Uint8Array), los documentos de una captura y las reglas de los errores conceptuales y del
 * uso de la demo. No tocan Firestore; repo.ts las usa y las vuelve a exportar.
 */

/** Errores conceptuales por ticket, como mucho (el mismo tope que valida parseTicketContent). */
export const MAX_MISCONCEPTIONS = 8;
/**
 * Bytes de imagen por documento de `slipImages`, como mucho. Firestore admite documentos de hasta 1 MiB; el resto
 * queda para los nombres de los campos y los metadatos.
 */
export const SLIP_IMAGES_MAX_BYTES = 1_000_000;

/** Lo que trae una captura; `putCapture` agrega el reclamo vacío y el registro de intentos de esta captura. */
export type CaptureSlip = Omit<SlipDoc, 'claim' | 'attempts'>;
/** Las imágenes de una captura; el ticket, el alumno y la captura salen de la tira. */
export type CaptureImages = Pick<SlipImagesDoc, 'boxesView' | 'boxesViewReversed' | 'boxes'>;

export function toBytes(data: Uint8Array): Bytes {
  return Bytes.fromUint8Array(data);
}

/** Los bytes de un campo leído, o null si el campo no es `Bytes`. */
export function fromBytes(value: unknown): Uint8Array | null {
  return value instanceof Bytes ? value.toUint8Array() : null;
}

export function classToData(c: ClassDoc): DocumentData {
  return { ...c, roster: c.roster ? toBytes(c.roster) : null };
}

export function classFromData(data: DocumentData): ClassDoc {
  return { ...(data as ClassDoc), roster: fromBytes(data.roster) };
}

export function slipImagesToData(images: SlipImagesDoc): DocumentData {
  return {
    ...images,
    boxesView: toBytes(images.boxesView),
    boxesViewReversed: toBytes(images.boxesViewReversed),
    boxes: images.boxes.map(toBytes),
  };
}

/** Las imágenes de una tira, o null si alguno de sus campos de bytes no lo es. */
export function slipImagesFromData(data: DocumentData): SlipImagesDoc | null {
  const boxesView = fromBytes(data.boxesView);
  const boxesViewReversed = fromBytes(data.boxesViewReversed);
  const boxes = Array.isArray(data.boxes) ? data.boxes.map(fromBytes) : null;
  if (!boxesView || !boxesViewReversed || !boxes || boxes.some((box) => box === null)) return null;
  return {
    ...(data as SlipImagesDoc),
    boxesView,
    boxesViewReversed,
    boxes: boxes as Uint8Array[],
    deleteAfter: typeof data.deleteAfter === 'number' ? data.deleteAfter : null,
  };
}

export function noteToData(note: NoteDoc): DocumentData {
  return { ...note, sealed: toBytes(note.sealed) };
}

/** Una nota, o null si `sealed` no es `Bytes`. */
export function noteFromData(data: DocumentData): NoteDoc | null {
  const sealed = fromBytes(data.sealed);
  return sealed ? { ...(data as NoteDoc), sealed } : null;
}

export function slipImagesByteSize(images: CaptureImages): number {
  return images.boxesView.byteLength + images.boxesViewReversed.byteLength + images.boxes.reduce((sum, box) => sum + box.byteLength, 0);
}

/**
 * Los dos documentos de una captura: la tira sin reclamo y con un registro de intentos vacío de esta captura, y sus
 * imágenes sin fecha de borrado. Lanza si no hay una imagen por casillero o si las imágenes no entran en un documento.
 */
export function captureDocs(slip: CaptureSlip, images: CaptureImages): { id: string; slip: SlipDoc; images: SlipImagesDoc } {
  if (images.boxes.length !== slip.boxCount) {
    throw new Error(`La captura trae ${images.boxes.length} imágenes de casilleros y la tira tiene ${slip.boxCount} casilleros`);
  }
  const size = slipImagesByteSize(images);
  if (size > SLIP_IMAGES_MAX_BYTES) {
    throw new Error(`Las imágenes de la tira pesan ${size} bytes; el tope por documento es ${SLIP_IMAGES_MAX_BYTES} bytes`);
  }
  return {
    id: slipId(slip.ticketId, slip.seat),
    slip: { ...slip, claim: null, attempts: { captureId: slip.captureId, log: {}, exhaustedBoxes: [] } },
    images: { ticketId: slip.ticketId, seat: slip.seat, captureId: slip.captureId, ...images, deleteAfter: null },
  };
}

/**
 * Agrega un error conceptual al final con el id `m<k>`, el menor k ≥ 1 que no esté usado. Lanza si el ticket ya tiene
 * el tope. Devuelve una lista nueva.
 */
export function withNewMisconception(
  misconceptions: readonly Misconception[],
  m: Omit<Misconception, 'id'>,
): { id: string; misconceptions: Misconception[] } {
  if (misconceptions.length >= MAX_MISCONCEPTIONS) {
    throw new Error(`Un ticket tiene como máximo ${MAX_MISCONCEPTIONS} errores conceptuales`);
  }
  const used = new Set(misconceptions.map((e) => e.id));
  let k = 1;
  while (used.has(`m${k}`)) k++;
  const id = `m${k}`;
  return { id, misconceptions: [...misconceptions, { ...m, id }] };
}

/** El día local del equipo, como `YYYY-MM-DD`: el `day` con que se cuenta el uso de la demo. */
export function localDay(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** El uso de la demo después de una llamada más en `day`: suma si es el mismo día; si no, empieza en 1. */
export function nextUsage(stored: UsageDoc | null, day: string): UsageDoc {
  const sameDay = stored !== null && stored.day === day && Number.isInteger(stored.calls) && stored.calls >= 0;
  return { day, calls: sameDay ? stored.calls + 1 : 1 };
}
