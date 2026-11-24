import type { ExpectedFile } from './photoBatch';

/**
 * `eval/sets/B/protocol.json`, with what the lab uses: 40 slips of 5 boxes. `split` belongs to the slip:
 * `ajuste` (the instructions could be tuned with it) or `medir` (the one that is measured). `note: 'no_letter'`: a choice
 * with something that is not a letter from A to D.
 */
export interface SetBProtocol {
  ticketId: string;
  slips: {
    seat: number;
    instrument: string;
    style: string;
    split: string;
    boxes: { id: string; n: number; type: string; expected: string; note?: string }[];
  }[];
}

/** The protocol as a file of what is expected: each box with the seat and the part of its slip, and its note if it has one. */
export function expectedFromProtocol(p: SetBProtocol): ExpectedFile {
  return {
    ticketId: p.ticketId,
    boxes: p.slips.flatMap((s) =>
      s.boxes.map((b) => ({
        id: b.id,
        seat: s.seat,
        n: b.n,
        expected: b.expected,
        type: b.type,
        split: s.split,
        ...(b.note === undefined ? {} : { note: b.note }),
      })),
    ),
  };
}

export type Phone = 'iphone16' | 'motog32';
export type Light = 'buena' | 'mala';
export interface PhotoMeta { phone: Phone; light: Light; seat: number }

const PHOTO_NAME = /^(iphone16|motog32)-(buena|mala)-([1-9][0-9]?)\.jpg$/;

/** Phone, light and seat of a set B photo (`<phone>-<light>-<seat>.jpg`), or null with any other name. */
export function photoMeta(file: string): PhotoMeta | null {
  const m = PHOTO_NAME.exec(file);
  return m ? { phone: m[1] as Phone, light: m[2] as Light, seat: Number(m[3]) } : null;
}
