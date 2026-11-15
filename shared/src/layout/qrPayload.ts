export interface QrPayload { layoutId: 'T1'; ticketId: string; seat: number; corner: 'A' | 'B' }

// Alfabeto de Crockford: sin I, L, O ni U.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const QR_FORMAT = /^T1:([0-9A-HJKMNP-TV-Z]{8}):([1-9][0-9]?):([AB])$/;

/** Lanza si el texto armado no pasa `decodeQr`: no se imprime un QR ilegible. */
export function encodeQr(p: QrPayload): string {
  const text = `${p.layoutId}:${p.ticketId}:${p.seat}:${p.corner}`;
  if (decodeQr(text) === null) throw new RangeError(`carga de QR fuera de formato: ${text}`);
  return text;
}

export function decodeQr(text: string): QrPayload | null {
  const m = QR_FORMAT.exec(text);
  if (!m) return null;
  return { layoutId: 'T1', ticketId: m[1], seat: Number(m[2]), corner: m[3] as 'A' | 'B' };
}

export function newTicketId(random: () => number = Math.random): string {
  let id = '';
  for (let i = 0; i < 8; i++) {
    const r = random();
    if (!(r >= 0 && r < 1)) throw new RangeError(`random() fuera de [0, 1): ${r}`);
    id += ALPHABET[Math.floor(r * ALPHABET.length)];
  }
  return id;
}
