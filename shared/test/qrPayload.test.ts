// shared/test/qrPayload.test.ts
import { expect, it } from 'vitest';
import vectors from '../vectors/qr.json';
import { decodeQr, encodeQr, newTicketId } from '../src/index';

it.each(vectors)('decodeQr $text', (v) => { expect(decodeQr(v.text)).toEqual(v.expect); });
it('ida y vuelta', () => {
  const p = { layoutId: 'T1', ticketId: 'TEST0001', seat: 17, corner: 'B' } as const;
  expect(encodeQr(p)).toBe('T1:TEST0001:17:B');
  expect(decodeQr(encodeQr(p))).toEqual(p);
});
it('genera identificadores válidos', () => {
  expect(newTicketId(() => 0.5)).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
});
it('encodeQr rechaza una carga fuera de formato', () => {
  const p = { layoutId: 'T1', ticketId: 'TEST0001', seat: 17, corner: 'A' } as const;
  expect(() => encodeQr({ ...p, seat: 100 })).toThrow();
  expect(() => encodeQr({ ...p, seat: 0 })).toThrow();
  expect(() => encodeQr({ ...p, ticketId: 'test0001' })).toThrow();
});
