import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { normalizeAnswer, resolveBox, summarizeRun, type AnswerType, type EvalRow, type Reading } from '@tiza/shared';
import protocol from '../../eval/sets/B/protocol.json';
import { downloadBeforeOverwrite, downloadsAtEnd, resumeRecord, type BenchRunRecord } from '../src/lab/benchRecord';
import { expectedBoxes, expectedProblems } from '../src/lab/photoBatch';
import type { BenchFailure, BenchProgress } from '../src/lab/runBench';
import { expectedFromProtocol, photoMeta } from '../src/lab/setB';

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

it('expectedFromProtocol da 200 casilleros con split y note', () => {
  const file = expectedFromProtocol(protocol);
  expect(file.ticketId).toBe('SETB0001');
  expect(file.boxes).toHaveLength(200);
  expect(file.boxes.find((b) => b.id === 'N17-C1')).toEqual(
    { id: 'N17-C1', seat: 17, n: 1, expected: '3', type: 'choice', split: 'medir', note: 'no_letter' });
  // Sin nota, sin la clave.
  expect(file.boxes.find((b) => b.id === 'N3-C1')).toEqual({ id: 'N3-C1', seat: 3, n: 1, expected: '64,3', type: 'decimal', split: 'ajuste' });
  expect(file.boxes.filter((b) => b.split === 'medir')).toHaveLength(135);
  expect(file.boxes.filter((b) => b.split === 'ajuste')).toHaveLength(65);
  expect(file.boxes.filter((b) => b.note === 'no_letter')).toHaveLength(6);
  // Los casilleros que se esperan en blanco en la parte medir: no cuentan como escritos en el informe.
  expect(file.boxes.filter((b) => b.split === 'medir' && b.expected === '').map((b) => b.id)).toEqual(
    ['N2-C3', 'N4-C1', 'N16-C4', 'N20-C3', 'N20-C4']);
  // Una opción sin letra no normaliza a propósito: no es un problema del archivo.
  expect(expectedProblems(file)).toEqual([]);
  const seat17 = expectedBoxes(file, 'SETB0001', 17, 5);
  expect(seat17.ok && seat17.boxes[0]).toEqual({ id: 'N17-C1', expected: '3', type: 'choice', split: 'medir', note: 'no_letter' });
  expect(seat17.ok && seat17.boxes[1]).toEqual({ id: 'N17-C2', expected: '34', type: 'integer', split: 'medir' });
});

it('photoMeta lee teléfono, luz y número, y da null con otro nombre', () => {
  expect(photoMeta('iphone16-buena-1.jpg')).toEqual({ phone: 'iphone16', light: 'buena', seat: 1 });
  expect(photoMeta('motog32-mala-40.jpg')).toEqual({ phone: 'motog32', light: 'mala', seat: 40 });
  for (const name of ['iphone16-4.jpg', 'motog32-12.jpg', 'pixel-buena-1.jpg', 'iphone16-media-1.jpg', 'iphone16-buena-0.jpg', 'iphone16-buena-1.png', 'IMG_1622.JPG']) {
    expect(photoMeta(name), name).toBeNull();
  }
  // Las 160 fotos del conjunto: 40 por teléfono y luz, una por N.º.
  const metas = readdirSync(new URL('../../eval/sets/B/photos', import.meta.url)).map((f) => photoMeta(f));
  expect(metas).toHaveLength(160);
  for (const phone of ['iphone16', 'motog32']) {
    for (const light of ['buena', 'mala']) {
      const seats = metas.filter((m) => m?.phone === phone && m.light === light).map((m) => m!.seat).sort((a, b) => a - b);
      expect(seats).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    }
  }
});

it('resumeRecord no repite una hoja', () => {
  const equivalence = { acceptEquivalentFractions: false };
  const evalRow = (sheet: string, boxId: string): EvalRow => ({
    sheet, boxId, type: 'integer', expected: '7', readings: [], state: resolveBox('integer', [], { arbiterAutoAccept: false }),
  });
  const failure = (sheet: string): BenchFailure => ({
    sheet, slip: 1, slipBoxIds: ['N1-C1', 'N1-C2'], readerId: 'nano:boxes_view', model: 'gemini-nano', failure: 'model_error',
    detail: 'on-device call timed out after 120 s', ms: 120000, at: 1,
  });
  const rows = [evalRow('iphone16-buena-1.jpg', 'N1-C1'), evalRow('iphone16-buena-1.jpg', 'N1-C2')];
  const saved: BenchRunRecord & { photos: string[] } = {
    set: 'B', recipe: 'local', arbiter: false,
    models: { readerA: 'gemini-3.1-flash-lite', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.5-flash-lite' },
    equivalence, device: 'pc', startedAt: '2026-11-24T12:00:00.000Z', finishedAt: '2026-11-24T12:30:00.000Z', error: null,
    pauseS: 0, calls: 3, rows, summary: summarizeRun(rows, equivalence), failures: [failure('iphone16-buena-1.jpg')],
    photos: ['iphone16-buena-1.jpg', 'motog32-buena-1.jpg'],
  };
  // La continuación volvió a leer la hoja guardada (no debería) y leyó la siguiente.
  const progress: BenchProgress = {
    rows: [evalRow('iphone16-buena-1.jpg', 'N1-C1'), evalRow('motog32-buena-1.jpg', 'N1-C1'), evalRow('motog32-buena-1.jpg', 'N1-C2')],
    failures: [failure('iphone16-buena-1.jpg'), failure('motog32-buena-1.jpg')],
    calls: 6,
    stopped: null,
  };
  const merged = resumeRecord(saved, progress);
  expect(merged.rows.map((r) => `${r.sheet} ${r.boxId}`)).toEqual([
    'iphone16-buena-1.jpg N1-C1', 'iphone16-buena-1.jpg N1-C2', 'motog32-buena-1.jpg N1-C1', 'motog32-buena-1.jpg N1-C2',
  ]);
  expect(merged.failures.map((f) => f.sheet)).toEqual(['iphone16-buena-1.jpg', 'motog32-buena-1.jpg']);
  // Las llamadas se hicieron todas: se suman.
  expect(merged.calls).toBe(9);
  expect(merged.summary).toEqual(summarizeRun(merged.rows, equivalence));
  // Lo demás es de la corrida guardada, también lo propio de cada página.
  expect(merged).toMatchObject({ set: 'B', recipe: 'local', startedAt: '2026-11-24T12:00:00.000Z', photos: saved.photos });
  expect(saved.rows).toHaveLength(2);
});

it('antes de que una corrida nueva pise un avance guardado con filas, se baja; una corrida continuada o cortada por Nano se baja al terminar', () => {
  const key = 'tiza.lab.bench.B.local';
  const row: EvalRow = {
    sheet: 'iphone16-buena-1.jpg', boxId: 'N1-C1', type: 'integer', expected: '7', readings: [],
    state: resolveBox('integer', [], { arbiterAutoAccept: false }),
  };
  const saved = {
    set: 'B', recipe: 'local', arbiter: false, startedAt: '2026-11-24T12:00:00.000Z', device: 'pc', rows: [row], stopped: 'device_timeouts',
  };
  expect(downloadBeforeOverwrite(saved, key)).toEqual({ fileName: 'B-local-2026-11-24-pc.json', data: saved });
  // Sin filas, o sin nada guardado, no hay nada que perder.
  expect(downloadBeforeOverwrite({ ...saved, rows: [] }, key)).toBeNull();
  expect(downloadBeforeOverwrite(null, key)).toBeNull();
  expect(downloadBeforeOverwrite('no es un registro', key)).toBeNull();
  // Con filas pero sin los datos del nombre de siempre, se baja igual, con el nombre de la clave.
  expect(downloadBeforeOverwrite({ rows: [row] }, key)).toEqual({ fileName: 'tiza.lab.bench.B.local.json', data: { rows: [row] } });

  expect(downloadsAtEnd(false, { stopped: null })).toBe(false);
  expect(downloadsAtEnd(false, { stopped: 'device_timeouts' })).toBe(true);
  expect(downloadsAtEnd(true, { stopped: null })).toBe(true);
});
