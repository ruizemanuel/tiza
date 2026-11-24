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

/** The generator is an untyped Node script: it is imported by URL. */
async function generator(): Promise<{ makeSetB: (seed: number) => unknown }> {
  return import(/* @vite-ignore */ new URL('../../scripts/make-set-b.mjs', import.meta.url).href);
}

it('40 slips of 5 boxes, numbered', () => {
  expect(protocol.ticketId).toBe('SETB0001');
  expect(protocol.seed).toBe(SEED);
  expect(protocol.slips.map((s) => s.seat)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  for (const s of protocol.slips) {
    expect(s.boxes.map((b) => b.n)).toEqual([1, 2, 3, 4, 5]);
    expect(s.boxes.map((b) => b.id)).toEqual(s.boxes.map((b) => `N${s.seat}-C${b.n}`));
  }
  expect(boxes).toHaveLength(200);
});

it('instrument and style in rotation; ajuste if the seat is a multiple of 3', () => {
  const instruments = ['lapiz', 'lapicera', 'marcador'];
  const styles = ['imprenta', 'cursiva', 'apurada', 'mano_no_dominante'];
  for (const s of protocol.slips) {
    expect(s.instrument).toBe(instruments[(s.seat - 1) % 3]);
    expect(s.style).toBe(styles[(s.seat - 1) % 4]);
    expect(s.split).toBe(s.seat % 3 === 0 ? 'ajuste' : 'medir');
  }
});

it('spreads the types: 60 integers, 40 fractions, 40 decimals, 20 percents, 20 choices and 20 words', () => {
  const byType: Record<string, number> = {};
  for (const b of boxes) byType[b.type] = (byType[b.type] ?? 0) + 1;
  expect(byType).toEqual({ integer: 60, fraction: 40, decimal: 40, percent: 20, choice: 20, word: 20 });
});

it('at least 8 fractions with a whole part, 6 blank boxes and 4 choices without a letter', () => {
  expect(count((b) => b.type === 'fraction' && /^\d+ \d+\/\d+$/.test(b.expected))).toBeGreaterThanOrEqual(8);
  expect(count((b) => b.expected === '')).toBeGreaterThanOrEqual(6);
  expect(count((b) => b.type === 'choice' && isNoLetter(b))).toBeGreaterThanOrEqual(4);
  // The note belongs only to the choices without a letter.
  expect(count((b) => 'note' in b)).toBe(count((b) => b.type === 'choice' && isNoLetter(b)));
});

it('the special boxes fall mostly in the medir part: 6 choices without a letter (4 or more in medir), 8 or more blanks (5 or more in medir)', () => {
  const noLetter = boxes.filter((b) => b.type === 'choice' && isNoLetter(b));
  const blanks = boxes.filter((b) => b.expected === '');
  expect(noLetter).toHaveLength(6);
  expect(noLetter.filter((b) => b.split === 'medir').length).toBeGreaterThanOrEqual(4);
  expect(blanks.length).toBeGreaterThanOrEqual(8);
  expect(blanks.filter((b) => b.split === 'medir').length).toBeGreaterThanOrEqual(5);
  // The choices without a letter come out of the 20 choices: the totals per type do not change.
  expect(count((b) => b.type === 'choice')).toBe(20);
});

it('every expected answer normalizes: a value of its type, blank, or invalid if it is a choice without a letter', () => {
  for (const b of boxes) {
    const kind = normalizeAnswer(b.type as AnswerType, b.expected).kind;
    const want = b.expected === '' ? 'blank' : isNoLetter(b) ? 'invalid' : 'value';
    expect(kind, `${b.id} "${b.expected}" (${b.type})`).toBe(want);
  }
  // A choice without a letter has something written: a number, a word or a mark, never A to D.
  for (const b of boxes.filter(isNoLetter)) expect(b.expected.trim()).not.toBe('');
});

it('summarizeRun counts as a silent error any value accepted in a choice without a letter, blank included', () => {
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
      row('-letter', [readA('A'), readB('A')]),
      row('-blank', [readA(''), readB(' ')]),
      row('-tiebreak', [readA('A'), readB('B'), arbiter('B')]),
    ];
  });
  const s = summarizeRun(rows, { acceptEquivalentFractions: false });
  expect(rows.map((r) => r.state.status)).toEqual(rows.map((_, i) => ['accepted', 'blank', 'arbitrated'][i % 3]));
  expect(s.autoAccepted).toBe(rows.length);
  expect(s.silentErrors.map((e) => e.boxId)).toEqual(rows.map((r) => r.boxId));
});

it('the file is what the generator produces with seed 20261116, and the generator is deterministic', async () => {
  const { makeSetB } = await generator();
  expect(makeSetB(SEED)).toEqual(protocol);
  expect(JSON.stringify(makeSetB(SEED))).toBe(JSON.stringify(makeSetB(SEED)));
  expect(makeSetB(SEED + 1)).not.toEqual(protocol);
});

it('expectedFromProtocol gives 200 boxes with split and note', () => {
  const file = expectedFromProtocol(protocol);
  expect(file.ticketId).toBe('SETB0001');
  expect(file.boxes).toHaveLength(200);
  expect(file.boxes.find((b) => b.id === 'N17-C1')).toEqual(
    { id: 'N17-C1', seat: 17, n: 1, expected: '3', type: 'choice', split: 'medir', note: 'no_letter' });
  // Without a note, without the key.
  expect(file.boxes.find((b) => b.id === 'N3-C1')).toEqual({ id: 'N3-C1', seat: 3, n: 1, expected: '64,3', type: 'decimal', split: 'ajuste' });
  expect(file.boxes.filter((b) => b.split === 'medir')).toHaveLength(135);
  expect(file.boxes.filter((b) => b.split === 'ajuste')).toHaveLength(65);
  expect(file.boxes.filter((b) => b.note === 'no_letter')).toHaveLength(6);
  // The boxes expected blank in the medir part: they do not count as written in the report.
  expect(file.boxes.filter((b) => b.split === 'medir' && b.expected === '').map((b) => b.id)).toEqual(
    ['N2-C3', 'N4-C1', 'N16-C4', 'N20-C3', 'N20-C4']);
  // A choice without a letter does not normalize on purpose: it is not a problem of the file.
  expect(expectedProblems(file)).toEqual([]);
  const seat17 = expectedBoxes(file, 'SETB0001', 17, 5);
  expect(seat17.ok && seat17.boxes[0]).toEqual({ id: 'N17-C1', expected: '3', type: 'choice', split: 'medir', note: 'no_letter' });
  expect(seat17.ok && seat17.boxes[1]).toEqual({ id: 'N17-C2', expected: '34', type: 'integer', split: 'medir' });
});

it('photoMeta reads phone, light and seat, and gives null with any other name', () => {
  expect(photoMeta('iphone16-buena-1.jpg')).toEqual({ phone: 'iphone16', light: 'buena', seat: 1 });
  expect(photoMeta('motog32-mala-40.jpg')).toEqual({ phone: 'motog32', light: 'mala', seat: 40 });
  for (const name of ['iphone16-4.jpg', 'motog32-12.jpg', 'pixel-buena-1.jpg', 'iphone16-media-1.jpg', 'iphone16-buena-0.jpg', 'iphone16-buena-1.png', 'IMG_1622.JPG']) {
    expect(photoMeta(name), name).toBeNull();
  }
  // The 160 photos of the set: 40 per phone and light, one per seat.
  const metas = readdirSync(new URL('../../eval/sets/B/photos', import.meta.url)).map((f) => photoMeta(f));
  expect(metas).toHaveLength(160);
  for (const phone of ['iphone16', 'motog32']) {
    for (const light of ['buena', 'mala']) {
      const seats = metas.filter((m) => m?.phone === phone && m.light === light).map((m) => m!.seat).sort((a, b) => a - b);
      expect(seats).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    }
  }
});

it('resumeRecord does not repeat a sheet', () => {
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
  // The continuation read the saved sheet again (it should not) and read the next one.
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
  // All the calls were made: they are added.
  expect(merged.calls).toBe(9);
  expect(merged.summary).toEqual(summarizeRun(merged.rows, equivalence));
  // The rest is the saved run's, including what each page adds.
  expect(merged).toMatchObject({ set: 'B', recipe: 'local', startedAt: '2026-11-24T12:00:00.000Z', photos: saved.photos });
  expect(saved.rows).toHaveLength(2);
});

it('before a new run overwrites saved progress with rows, it is downloaded; a continued run, or one cut short by Nano, is downloaded at the end', () => {
  const key = 'tiza.lab.bench.B.local';
  const row: EvalRow = {
    sheet: 'iphone16-buena-1.jpg', boxId: 'N1-C1', type: 'integer', expected: '7', readings: [],
    state: resolveBox('integer', [], { arbiterAutoAccept: false }),
  };
  const saved = {
    set: 'B', recipe: 'local', arbiter: false, startedAt: '2026-11-24T12:00:00.000Z', device: 'pc', rows: [row], stopped: 'device_timeouts',
  };
  expect(downloadBeforeOverwrite(saved, key)).toEqual({ fileName: 'B-local-2026-11-24-pc.json', data: saved });
  // Without rows, or with nothing saved, there is nothing to lose.
  expect(downloadBeforeOverwrite({ ...saved, rows: [] }, key)).toBeNull();
  expect(downloadBeforeOverwrite(null, key)).toBeNull();
  expect(downloadBeforeOverwrite('not a record', key)).toBeNull();
  // With rows but without the data for the usual name, it is downloaded anyway, with the key name.
  expect(downloadBeforeOverwrite({ rows: [row] }, key)).toEqual({ fileName: 'tiza.lab.bench.B.local.json', data: { rows: [row] } });

  expect(downloadsAtEnd(false, { stopped: null })).toBe(false);
  expect(downloadsAtEnd(false, { stopped: 'device_timeouts' })).toBe(true);
  expect(downloadsAtEnd(true, { stopped: null })).toBe(true);
});
