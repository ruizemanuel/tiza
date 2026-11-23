import type { ExpectedFile } from './photoBatch';

/**
 * `eval/sets/B/protocol.json`, con lo que usa el laboratorio: 40 tiras de 5 casilleros. `split` es de la tira:
 * `ajuste` (las instrucciones se podrían ajustar con ella) o `medir` (la que se mide). `note: 'no_letter'`: una opción
 * con algo que no es una letra de la A a la D.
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

/** El protocolo como archivo de lo esperado: cada casillero con el N.º y la parte de su tira, y su nota si tiene. */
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

/** Teléfono, luz y N.º de una foto del conjunto B (`<teléfono>-<luz>-<N.º>.jpg`), o null con otro nombre. */
export function photoMeta(file: string): PhotoMeta | null {
  const m = PHOTO_NAME.exec(file);
  return m ? { phone: m[1] as Phone, light: m[2] as Light, seat: Number(m[3]) } : null;
}
