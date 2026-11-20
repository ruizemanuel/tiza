import { expect, it } from 'vitest';
import { normalizeAnswer, resolveBox, summarizeRun, type AnswerType, type EvalRow, type Reading } from '@tiza/shared';
import protocol from '../../eval/sets/B/protocol.json';

const SEED = 20261116;
const boxes = protocol.slips.flatMap((s) => s.boxes.map((b) => ({ ...b, seat: s.seat, split: s.split })));
const count = (pred: (b: (typeof boxes)[number]) => boolean) => boxes.filter(pred).length;
const isNoLetter = (b: object) => 'note' in b && b.note === 'no_letter';

/** El generador es un script de Node sin tipos: se importa por URL. */
async function generator(): Promise<{ makeSetB: (seed: number) => unknown }> {
  return import(/* @vite-ignore */ new URL('../../scripts/make-set-b.mjs', import.meta.url).href);
}

it('40 tiras de 5 casilleros, numeradas', () => {
  expect(protocol.ticketId).toBe('SETB0001');
  expect(protocol.seed).toBe(SEED);
  expect(protocol.slips.map((s) => s.seat)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  for (const s of protocol.slips) {
    expect(s.boxes.map((b) => b.n)).toEqual([1, 2, 3, 4, 5]);
    expect(s.boxes.map((b) => b.id)).toEqual(s.boxes.map((b) => `N${s.seat}-C${b.n}`));
  }
  expect(boxes).toHaveLength(200);
});

it('instrumento y estilo en rotación; ajuste si el N.º es múltiplo de 3', () => {
  const instruments = ['lapiz', 'lapicera', 'marcador'];
  const styles = ['imprenta', 'cursiva', 'apurada', 'mano_no_dominante'];
  for (const s of protocol.slips) {
    expect(s.instrument).toBe(instruments[(s.seat - 1) % 3]);
    expect(s.style).toBe(styles[(s.seat - 1) % 4]);
    expect(s.split).toBe(s.seat % 3 === 0 ? 'ajuste' : 'medir');
  }
});

it('reparte los tipos: 60 enteros, 40 fracciones, 40 decimales, 20 porcentajes, 20 opciones y 20 palabras', () => {
  const byType: Record<string, number> = {};
  for (const b of boxes) byType[b.type] = (byType[b.type] ?? 0) + 1;
  expect(byType).toEqual({ integer: 60, fraction: 40, decimal: 40, percent: 20, choice: 20, word: 20 });
});

it('al menos 8 fracciones con parte entera, 6 casilleros en blanco y 4 opciones sin letra', () => {
  expect(count((b) => b.type === 'fraction' && /^\d+ \d+\/\d+$/.test(b.expected))).toBeGreaterThanOrEqual(8);
  expect(count((b) => b.expected === '')).toBeGreaterThanOrEqual(6);
  expect(count((b) => b.type === 'choice' && isNoLetter(b))).toBeGreaterThanOrEqual(4);
  // La nota es solo de las opciones sin letra.
  expect(count((b) => 'note' in b)).toBe(count((b) => b.type === 'choice' && isNoLetter(b)));
});

it('los casilleros especiales caen sobre todo en la parte de medir: 6 opciones sin letra (4 o más en medir), 8 o más blancos (5 o más en medir)', () => {
  const noLetter = boxes.filter((b) => b.type === 'choice' && isNoLetter(b));
  const blanks = boxes.filter((b) => b.expected === '');
  expect(noLetter).toHaveLength(6);
  expect(noLetter.filter((b) => b.split === 'medir').length).toBeGreaterThanOrEqual(4);
  expect(blanks.length).toBeGreaterThanOrEqual(8);
  expect(blanks.filter((b) => b.split === 'medir').length).toBeGreaterThanOrEqual(5);
  // Las opciones sin letra salen de las 20 opciones: los totales por tipo no cambian.
  expect(count((b) => b.type === 'choice')).toBe(20);
});

it('cada respuesta esperada normaliza: valor de su tipo, blanco, o inválida si es una opción sin letra', () => {
  for (const b of boxes) {
    const kind = normalizeAnswer(b.type as AnswerType, b.expected).kind;
    const want = b.expected === '' ? 'blank' : isNoLetter(b) ? 'invalid' : 'value';
    expect(kind, `${b.id} «${b.expected}» (${b.type})`).toBe(want);
  }
  // Una opción sin letra lleva algo escrito: un número, una palabra o una marca, nunca A a D.
  for (const b of boxes.filter(isNoLetter)) expect(b.expected.trim()).not.toBe('');
});

it('summarizeRun cuenta como error silencioso cualquier valor aceptado en una opción sin letra, incluido el blanco', () => {
  const readA = (raw: string): Reading =>
    ({ readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw, ms: 1, at: 1 });
  const readB = (raw: string): Reading =>
    ({ readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.1-flash-lite', raw, ms: 1, at: 1 });
  const arbiter = (raw: string): Reading =>
    ({ readerId: 'cloud:arbiter', kind: 'arbiter', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw, ms: 1, at: 2 });
  const rows: EvalRow[] = boxes.filter(isNoLetter).flatMap((b) => {
    const row = (suffix: string, readings: Reading[]): EvalRow => ({
      sheet: 'B', boxId: `${b.id}${suffix}`, type: 'choice', expected: b.expected, readings,
      state: resolveBox('choice', readings, { arbiterAutoAccept: true }),
    });
    return [
      row('-letra', [readA('A'), readB('A')]),
      row('-blanco', [readA(''), readB(' ')]),
      row('-desempate', [readA('A'), readB('B'), arbiter('B')]),
    ];
  });
  const s = summarizeRun(rows, { acceptEquivalentFractions: false });
  expect(rows.map((r) => r.state.status)).toEqual(rows.map((_, i) => ['accepted', 'blank', 'arbitrated'][i % 3]));
  expect(s.autoAccepted).toBe(rows.length);
  expect(s.silentErrors.map((e) => e.boxId)).toEqual(rows.map((r) => r.boxId));
});

it('el archivo es el que sale del generador con la semilla 20261116, y el generador es determinista', async () => {
  const { makeSetB } = await generator();
  expect(makeSetB(SEED)).toEqual(protocol);
  expect(JSON.stringify(makeSetB(SEED))).toBe(JSON.stringify(makeSetB(SEED)));
  expect(makeSetB(SEED + 1)).not.toEqual(protocol);
});
