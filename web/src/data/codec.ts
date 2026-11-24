import { Bytes } from 'firebase/firestore';
import type { DocumentData } from 'firebase/firestore';
import type { Misconception } from '@tiza/shared';
import { slipId } from './schema';
import type { ClassDoc, NoteDoc, SlipDoc, SlipImagesDoc, UsageDoc } from './schema';

/*
 * Pure functions over the documents: the Uint8Array ↔ Bytes conversion (the SDK accepts bytes only as `Bytes`; the
 * rest of the app only sees Uint8Array), the documents of a capture and the rules for misconceptions and for the
 * demo's usage. They do not touch Firestore; repo.ts uses them and re-exports them.
 */

/** Misconceptions per ticket, at most (the same cap that parseTicketContent validates). */
export const MAX_MISCONCEPTIONS = 8;
/**
 * Image bytes per `slipImages` document, at most. Firestore admits documents of up to 1 MiB; the rest
 * is left for the field names and the metadata.
 */
export const SLIP_IMAGES_MAX_BYTES = 1_000_000;

/** What a capture brings; `putCapture` adds the empty claim and this capture's attempt log. */
export type CaptureSlip = Omit<SlipDoc, 'claim' | 'attempts'>;
/** The images of a capture; the ticket, the student and the capture come from the slip. */
export type CaptureImages = Pick<SlipImagesDoc, 'boxesView' | 'boxesViewReversed' | 'boxes'>;

export function toBytes(data: Uint8Array): Bytes {
  return Bytes.fromUint8Array(data);
}

/** The bytes of a field read, or null if the field is not `Bytes`. */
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

/** The images of a slip, or null if any of its bytes fields is not one. */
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

/** A note, or null if `sealed` is not `Bytes`. */
export function noteFromData(data: DocumentData): NoteDoc | null {
  const sealed = fromBytes(data.sealed);
  return sealed ? { ...(data as NoteDoc), sealed } : null;
}

export function slipImagesByteSize(images: CaptureImages): number {
  return images.boxesView.byteLength + images.boxesViewReversed.byteLength + images.boxes.reduce((sum, box) => sum + box.byteLength, 0);
}

/**
 * The two documents of a capture: the slip without a claim and with this capture's empty attempt log, and its images
 * without a deletion date. Throws if there is not one image per box or if the images do not fit in a document.
 */
export function captureDocs(slip: CaptureSlip, images: CaptureImages): { id: string; slip: SlipDoc; images: SlipImagesDoc } {
  if (images.boxes.length !== slip.boxCount) {
    throw new Error(`La captura trae ${images.boxes.length} imágenes de casilleros y la tira tiene ${slip.boxCount} casilleros`);
  }
  const size = slipImagesByteSize(images);
  if (size > SLIP_IMAGES_MAX_BYTES) {
    throw new Error(`The slip's images weigh ${size} bytes; the cap per document is ${SLIP_IMAGES_MAX_BYTES} bytes`);
  }
  return {
    id: slipId(slip.ticketId, slip.seat),
    slip: { ...slip, claim: null, attempts: { captureId: slip.captureId, log: {}, exhaustedBoxes: [] } },
    images: { ticketId: slip.ticketId, seat: slip.seat, captureId: slip.captureId, ...images, deleteAfter: null },
  };
}

/**
 * Appends a misconception at the end with the id `m<k>`, the smallest k ≥ 1 that is not in use. Throws if the ticket
 * already has the cap. Returns a new list.
 */
export function withNewMisconception(
  misconceptions: readonly Misconception[],
  m: Omit<Misconception, 'id'>,
): { id: string; misconceptions: Misconception[] } {
  if (misconceptions.length >= MAX_MISCONCEPTIONS) {
    throw new Error(`A ticket has at most ${MAX_MISCONCEPTIONS} misconceptions`);
  }
  const used = new Set(misconceptions.map((e) => e.id));
  let k = 1;
  while (used.has(`m${k}`)) k++;
  const id = `m${k}`;
  return { id, misconceptions: [...misconceptions, { ...m, id }] };
}

/** The device's local day, as `YYYY-MM-DD`: the `day` by which the demo's usage is counted. */
export function localDay(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The demo's usage after one more call on `day`: adds if it is the same day; otherwise, starts at 1. */
export function nextUsage(stored: UsageDoc | null, day: string): UsageDoc {
  const sameDay = stored !== null && stored.day === day && Number.isInteger(stored.calls) && stored.calls >= 0;
  return { day, calls: sameDay ? stored.calls + 1 : 1 };
}
