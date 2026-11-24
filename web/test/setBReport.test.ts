import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { resolveBox, summarizeRun, type AnswerType, type EvalRow, type Reading } from '@tiza/shared';
import type { SetBProtocol } from '../src/lab/setB';
import {
  COMPOSITION_ROLES,
  COMPOSITIONS,
  composeRows,
  setBMarkdown,
  setBReport,
  type Composition,
  type SetBRunRecord,
} from '../src/lab/setBReport';

type Primary = 'nano:per_box' | 'nano:boxes_view' | 'cloud:boxes_view' | 'cloud:boxes_view_reversed';
const MODEL: Record<Primary, string> = {
  'nano:per_box': 'gemini-nano',
  'nano:boxes_view': 'gemini-nano',
  'cloud:boxes_view': 'gemini-3.1-flash-lite',
  'cloud:boxes_view_reversed': 'gemini-3.5-flash-lite',
};
const read = (readerId: Primary, raw: string): Reading => ({
  readerId,
  kind: readerId === 'nano:per_box' ? 'per_box' : 'boxes_view',
  source: readerId.startsWith('nano:') ? 'ON_DEVICE' : 'IN_CLOUD',
  model: MODEL[readerId],
  raw,
  ms: 5,
  at: 1,
});
const row = (sheet: string, boxId: string, type: AnswerType, expected: string, readings: Reading[]): EvalRow =>
  ({ sheet, boxId, type, expected, readings, state: resolveBox(type, readings, { arbiterAutoAccept: false }) });
/** Las filas de las dos corridas para un casillero en una foto. `raws`: nano por casillero, nano vista, nube vista, nube invertida. */
const both = (sheet: string, boxId: string, type: AnswerType, expected: string, raws: string | [string, string, string, string]) => {
  const [a, b, c, d] = typeof raws === 'string' ? [raws, raws, raws, raws] : raws;
  return {
    local: row(sheet, boxId, type, expected, [read('nano:per_box', a), read('nano:boxes_view', b)]),
    cloud: row(sheet, boxId, type, expected, [read('cloud:boxes_view', c), read('cloud:boxes_view_reversed', d)]),
  };
};
const CLEAN = [false, false, false, false, false];
const EQUIVALENCE = { acceptEquivalentFractions: false };
const run = (recipe: 'local' | 'cloud', rows: EvalRow[], cropFlags: Record<string, boolean[]> = {}): SetBRunRecord => ({
  set: 'B',
  recipe,
  arbiter: false,
  models: { readerA: 'gemini-3.1-flash-lite', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.5-flash-lite' },
  equivalence: EQUIVALENCE,
  device: 'pc',
  startedAt: '2026-11-24T12:00:00.000Z',
  finishedAt: '2026-11-24T14:00:00.000Z',
  error: null,
  pauseS: 0,
  calls: recipe === 'local' ? 6 * new Set(rows.map((r) => r.sheet)).size : 2 * new Set(rows.map((r) => r.sheet)).size,
  rows,
  summary: summarizeRun(rows, EQUIVALENCE),
  failures: [],
  rectification: 'refined',
  boxCount: 5,
  cropFlags,
});
/** Las dos corridas, leídas con las marcas `cropFlags` (por foto). */
const runs = (pairs: { local: EvalRow; cloud: EvalRow }[], cropFlags: Record<string, boolean[]> = {}) =>
  ({ local: run('local', pairs.map((p) => p.local), cropFlags), cloud: run('cloud', pairs.map((p) => p.cloud), cropFlags) });

const PROTOCOL: SetBProtocol = {
  ticketId: 'SETB0001',
  slips: [
    {
      seat: 1, instrument: 'lapiz', style: 'imprenta', split: 'medir', boxes: [
        { id: 'N1-C1', n: 1, type: 'integer', expected: '7' },
        { id: 'N1-C2', n: 2, type: 'fraction', expected: '3/4' },
        { id: 'N1-C3', n: 3, type: 'word', expected: 'gato' },
        { id: 'N1-C4', n: 4, type: 'choice', expected: '3', note: 'no_letter' },
        { id: 'N1-C5', n: 5, type: 'integer', expected: '' },
      ],
    },
    {
      seat: 3, instrument: 'marcador', style: 'apurada', split: 'ajuste', boxes: [
        { id: 'N3-C1', n: 1, type: 'decimal', expected: '0,5' },
        { id: 'N3-C2', n: 2, type: 'integer', expected: '12' },
        { id: 'N3-C3', n: 3, type: 'percent', expected: '25%' },
        { id: 'N3-C4', n: 4, type: 'choice', expected: 'B' },
        { id: 'N3-C5', n: 5, type: 'word', expected: 'sol' },
      ],
    },
  ],
};
const SEAT1 = ['iphone16-buena-1.jpg', 'iphone16-mala-1.jpg', 'motog32-buena-1.jpg', 'motog32-mala-1.jpg'];

type Edges = { left: number | null; right: number | null; top: number | null; bottom: number | null };
const EDGES: Edges[] = Array.from({ length: 5 }, () => ({ left: 0.1, right: -0.2, top: 0.3, bottom: 0 }));
/** Una foto del lote, con la forma de BatchPhoto que lee el informe (`photo` y `refined`). */
const lotePhoto = (photo: string, o: { refined?: boolean; boxFit?: string[]; cropFlags?: boolean[]; edges?: Edges[] } = {}) => {
  const refined = o.refined ?? true;
  return {
    photo,
    ok: true,
    refined: {
      refinement: refined ? { refined: true, vertices: 20, rejected: 0 } : { refined: false, reason: 'too_few_vertices', pass: 1 },
      boxFit: o.boxFit ?? (refined ? ['box', 'box', 'box', 'box', 'box'] : ['slip', 'slip', 'slip', 'slip', 'slip']),
      cropFlags: o.cropFlags ?? (refined ? CLEAN : [true, true, true, true, true]),
      boxEdges: { boxes: o.edges ?? EDGES, maxAbsMm: 0.3, maxMeasuredAbsMm: 0.3, missing: 0 },
    },
  };
};
type Lote = { photos: ReturnType<typeof lotePhoto>[] };
const lote = (photos: ReturnType<typeof lotePhoto>[]) => ({ kind: 'slip-batch', boxCount: 5, photos });
const NO_PARITY = { kind: 'slip-parity', differences: [] };
const loteOf = (pairs: { local: EvalRow }[]) => lote([...new Set(pairs.map((p) => p.local.sheet))].map((photo) => lotePhoto(photo)));
/** Las marcas de la versión refinada de cada foto del lote: las que lleva una corrida leída con esos recortes. */
const flagsOf = (l: Lote) => Object.fromEntries(l.photos.map((p) => [p.photo, p.refined.cropFlags]));
/** El informe de las dos corridas leídas con los recortes del lote. */
const reportOf = (pairs: { local: EvalRow; cloud: EvalRow }[], l: Lote = loteOf(pairs)) =>
  setBReport({ ...runs(pairs, flagsOf(l)), protocol: PROTOCOL, lote: l, parity: NO_PARITY });

it('composeRows usa solo los dos roles de la composición', () => {
  const p = both('iphone16-buena-1.jpg', 'N1-C2', 'fraction', '3/4', '3/4');
  const flags = new Map([['iphone16-buena-1.jpg', CLEAN]]);
  const [c] = composeRows([p.local], [p.cloud], 'local_nano_cloud', flags);
  expect(c.state).toMatchObject({ status: 'accepted', value: '3/4' });
  expect(c.readings.map((r) => r.readerId)).toEqual(['nano:per_box', 'cloud:boxes_view']);
  expect(c).toMatchObject({ sheet: 'iphone16-buena-1.jpg', boxId: 'N1-C2', type: 'fraction', expected: '3/4' });
  expect(COMPOSITIONS).toEqual(['local_nano_nano', 'local_nano_cloud', 'cloud']);
  expect(COMPOSITION_ROLES).toEqual({
    local_nano_nano: ['nano:per_box', 'nano:boxes_view'],
    local_nano_cloud: ['nano:per_box', 'cloud:boxes_view'],
    cloud: ['cloud:boxes_view', 'cloud:boxes_view_reversed'],
  });
  for (const composition of COMPOSITIONS) {
    expect(composeRows([p.local], [p.cloud], composition, flags)[0].readings.map((r) => r.readerId)).toEqual(COMPOSITION_ROLES[composition]);
  }
});

it('composeRows con el borde impreso marcado manda a revisión aunque coincidan (crop_flagged)', () => {
  const p = both('iphone16-buena-1.jpg', 'N1-C2', 'fraction', '3/4', '3/4');
  const flags = new Map([['iphone16-buena-1.jpg', [false, true, false, false, false]]]);
  for (const composition of COMPOSITIONS) {
    expect(composeRows([p.local], [p.cloud], composition, flags)[0].state).toMatchObject(
      { status: 'needs_review', reason: 'crop_flagged', candidates: ['3/4'] });
  }
  // Otro casillero de la misma foto, sin marca, se acepta.
  const q = both('iphone16-buena-1.jpg', 'N1-C1', 'integer', '7', '7');
  expect(composeRows([q.local], [q.cloud], 'cloud', flags)[0].state.status).toBe('accepted');
  // Sin las marcas de la foto, el recorte cuenta como marcado.
  expect(composeRows([q.local], [q.cloud], 'cloud', new Map())[0].state).toMatchObject({ status: 'needs_review', reason: 'crop_flagged' });
});

it('composeRows: un word con dos lecturas de Nano iguales va a revisión (word_local); con la composición de nube se acepta', () => {
  const p = both('iphone16-buena-1.jpg', 'N1-C3', 'word', 'gato', 'gato');
  const flags = new Map([['iphone16-buena-1.jpg', CLEAN]]);
  const state = (composition: Composition) => composeRows([p.local], [p.cloud], composition, flags)[0].state;
  expect(state('local_nano_nano')).toMatchObject({ status: 'needs_review', reason: 'word_local', candidates: ['gato'] });
  expect(state('local_nano_cloud')).toMatchObject({ status: 'needs_review', reason: 'word_local' });
  expect(state('cloud')).toMatchObject({ status: 'accepted', value: 'gato' });
});

it('composeRows: una fracción impropia sin parte entera va a revisión (improper_fraction) con cualquier composición', () => {
  // Conjunto B: los dos modelos de nube leyeron «8 1/2» como «81/2».
  const p = both('iphone16-buena-1.jpg', 'N1-C2', 'fraction', '8 1/2', '81/2');
  const flags = new Map([['iphone16-buena-1.jpg', CLEAN]]);
  for (const composition of COMPOSITIONS) {
    expect(composeRows([p.local], [p.cloud], composition, flags)[0].state).toMatchObject(
      { status: 'needs_review', reason: 'improper_fraction', candidates: ['81/2'] });
  }
  // El número mixto se acepta.
  const q = both('iphone16-buena-1.jpg', 'N1-C2', 'fraction', '8 1/2', '8 1/2');
  expect(composeRows([q.local], [q.cloud], 'cloud', flags)[0].state).toMatchObject({ status: 'accepted', value: '8 1/2' });
});

it('composeRows: si falta una de las dos lecturas (una llamada que falló), queda pending y no cuenta como aceptado', () => {
  // La vista de Nano falló en esta foto, y la corrida de nube no la leyó; la de nube leyó otra que la local no tiene.
  const local = [row('iphone16-buena-1.jpg', 'N1-C1', 'integer', '7', [read('nano:per_box', '7')])];
  const cloud = [both('motog32-buena-1.jpg', 'N1-C1', 'integer', '7', '7').cloud];
  const flags = new Map([['iphone16-buena-1.jpg', CLEAN], ['motog32-buena-1.jpg', CLEAN]]);
  const composed = (composition: Composition) => composeRows(local, cloud, composition, flags);
  for (const composition of COMPOSITIONS) {
    expect(composed(composition).map((r) => r.sheet)).toEqual(['iphone16-buena-1.jpg', 'motog32-buena-1.jpg']);
  }
  expect(composed('local_nano_nano').map((r) => r.state.status)).toEqual(['pending', 'pending']);
  expect(composed('local_nano_nano')[1].readings).toEqual([]);
  expect(composed('local_nano_cloud').map((r) => r.state.status)).toEqual(['pending', 'pending']);
  expect(composed('cloud').map((r) => r.state.status)).toEqual(['pending', 'accepted']);
  expect(summarizeRun(composed('local_nano_cloud'), EQUIVALENCE).autoAccepted).toBe(0);
});

it('setBReport separa medir y ajuste y cuenta casilleros distintos', () => {
  const pairs = [
    ...SEAT1.map((photo) => both(photo, 'N1-C1', 'integer', '7', '7')),
    both('iphone16-buena-3.jpg', 'N3-C1', 'decimal', '0,5', '0,5'),
    both('motog32-mala-3.jpg', 'N3-C1', 'decimal', '0,5', '0,8'),
  ];
  const report = reportOf(pairs);
  expect(Object.keys(report)).toEqual(['runs', 'compositions', 'noLetter', 'refinement']);
  expect(report.runs).toEqual({
    local: { file: 'B-local-2026-11-24-pc.json', startedAt: '2026-11-24T12:00:00.000Z', calls: 36, failures: 0 },
    cloud: { file: 'B-cloud-2026-11-24-pc.json', startedAt: '2026-11-24T12:00:00.000Z', calls: 12, failures: 0 },
  });
  for (const composition of COMPOSITIONS) {
    const { medir, ajuste } = report.compositions[composition];
    expect(Object.keys(medir)).toEqual([
      'summary', 'rows', 'writtenBoxes', 'acceptedBoxes', 'upperBound', 'blankBoxes', 'silentErrors',
      'byPhone', 'byLight', 'byInstrument', 'byStyle', 'byType', 'byFit',
    ]);
    expect(medir).toMatchObject({ rows: 4, writtenBoxes: 1, acceptedBoxes: 1, upperBound: 3, blankBoxes: { boxes: 0, acceptedBlank: 0 }, silentErrors: [] });
    expect(medir.summary).toMatchObject({ n: 4, autoAccepted: 4, silentErrors: [], sharedWrongValues: 0 });
    expect(medir.byPhone).toEqual({
      iphone16: { rows: 2, autoAccepted: 2, silentErrors: 0 },
      motog32: { rows: 2, autoAccepted: 2, silentErrors: 0 },
    });
    expect(medir.byLight).toEqual({
      buena: { rows: 2, autoAccepted: 2, silentErrors: 0 },
      mala: { rows: 2, autoAccepted: 2, silentErrors: 0 },
    });
    expect(medir.byInstrument).toEqual({
      lapiz: { rows: 4, autoAccepted: 4, silentErrors: 0 },
      marcador: { rows: 0, autoAccepted: 0, silentErrors: 0 },
    });
    expect(medir.byStyle).toEqual({
      imprenta: { rows: 4, autoAccepted: 4, silentErrors: 0 },
      apurada: { rows: 0, autoAccepted: 0, silentErrors: 0 },
    });
    expect(Object.keys(medir.byType)).toEqual(['integer', 'decimal', 'fraction', 'percent', 'choice', 'word']);
    expect(medir.byType.integer).toEqual({ rows: 4, autoAccepted: 4, silentErrors: 0 });
    expect(medir.byFit).toEqual({ box: { rows: 4, autoAccepted: 4, silentErrors: 0 }, slip: { rows: 0, autoAccepted: 0, silentErrors: 0 } });

    // En ajuste, un valor aceptado e incorrecto: sin cota.
    expect(ajuste).toMatchObject({ rows: 2, writtenBoxes: 1, acceptedBoxes: 1, upperBound: null });
    expect(ajuste.silentErrors).toEqual([{ photo: 'motog32-mala-3.jpg', boxId: 'N3-C1', expected: '0,5', got: '0.8' }]);
    expect(ajuste.summary.sharedWrongValues).toBe(1);
    expect(ajuste.byInstrument.marcador).toEqual({ rows: 2, autoAccepted: 2, silentErrors: 1 });
  }
});

it('los casilleros que se esperaban en blanco no son escritos ni entran en la cota: van en blankBoxes', () => {
  const pairs = [
    ...SEAT1.map((photo) => both(photo, 'N1-C1', 'integer', '7', '7')),
    // N1-C5 se esperaba en blanco: en blanco en tres fotos; en la cuarta, Nano por casillero lee un «1».
    ...SEAT1.slice(0, 3).map((photo) => both(photo, 'N1-C5', 'integer', '', '')),
    both('motog32-mala-1.jpg', 'N1-C5', 'integer', '', ['1', '', '', '']),
  ];
  const report = reportOf(pairs);
  for (const composition of COMPOSITIONS) {
    const { medir } = report.compositions[composition];
    expect(medir).toMatchObject({ rows: 8, writtenBoxes: 1, acceptedBoxes: 1, upperBound: 3, blankBoxes: { boxes: 1, acceptedBlank: 1 } });
    // Las filas, el resumen y los desgloses siguen con todas las filas.
    expect(medir.summary.n).toBe(8);
    expect(medir.byType.integer.rows).toBe(8);
  }
  expect(report.compositions.local_nano_nano.medir.summary.autoAccepted).toBe(7);
  expect(report.compositions.cloud.medir.summary.autoAccepted).toBe(8);

  // Un casillero en blanco que no se acepta en blanco en ninguna foto; uno aceptado en blanco no hace cota.
  const never = reportOf([both('iphone16-buena-1.jpg', 'N1-C5', 'integer', '', ['', '1', '', '2'])]);
  const part = (c: Composition) => never.compositions[c].medir;
  expect(part('local_nano_nano')).toMatchObject({ writtenBoxes: 0, acceptedBoxes: 0, upperBound: null, blankBoxes: { boxes: 1, acceptedBlank: 0 } });
  expect(part('cloud')).toMatchObject({ blankBoxes: { boxes: 1, acceptedBlank: 0 } });
  expect(part('local_nano_cloud')).toMatchObject({ writtenBoxes: 0, acceptedBoxes: 0, upperBound: null, blankBoxes: { boxes: 1, acceptedBlank: 1 } });
});

it('un no_letter aceptado como "B", o como en blanco, es un error silencioso', () => {
  const pairs = [
    both('iphone16-buena-1.jpg', 'N1-C4', 'choice', '3', 'B'),
    both('iphone16-mala-1.jpg', 'N1-C4', 'choice', '3', ''),
    // Nano no coincide; la nube acepta «A».
    both('motog32-buena-1.jpg', 'N1-C4', 'choice', '3', ['B', 'C', 'A', 'A']),
  ];
  const report = reportOf(pairs);
  expect(report.noLetter).toEqual({
    local_nano_nano: { rows: 3, accepted: 2, silent: 2 },
    local_nano_cloud: { rows: 3, accepted: 2, silent: 2 },
    cloud: { rows: 3, accepted: 3, silent: 3 },
  });
  expect(report.compositions.cloud.medir.silentErrors).toEqual([
    { photo: 'iphone16-buena-1.jpg', boxId: 'N1-C4', expected: '3', got: 'B' },
    { photo: 'iphone16-mala-1.jpg', boxId: 'N1-C4', expected: '3', got: null },
    { photo: 'motog32-buena-1.jpg', boxId: 'N1-C4', expected: '3', got: 'A' },
  ]);
  expect(report.compositions.local_nano_nano.medir).toMatchObject({ acceptedBoxes: 1, upperBound: null });
});

it('setBReport rechaza una corrida que no se leyó con refined y tiras de 5 casilleros', () => {
  const pairs = [both('iphone16-buena-1.jpg', 'N1-C1', 'integer', '7', '7')];
  const l = loteOf(pairs);
  const { local, cloud } = runs(pairs, flagsOf(l));
  const report = (r: { local: SetBRunRecord; cloud: SetBRunRecord }) => () => setBReport({ ...r, protocol: PROTOCOL, lote: l, parity: NO_PARITY });
  expect(report({ local, cloud: { ...cloud, rectification: 'raw' } })).toThrow(
    'B-cloud-2026-11-24-pc.json: se leyó con raw y tiras de 5 casilleros; el informe pide refined y 5');
  expect(report({ local: { ...local, boxCount: 4 }, cloud })).toThrow(
    'B-local-2026-11-24-pc.json: se leyó con refined y tiras de 4 casilleros; el informe pide refined y 5');
  expect(report({ local, cloud })).not.toThrow();
});

it('setBReport rechaza una corrida cuyas marcas no son las del lote, o sin las marcas de una foto que leyó', () => {
  const pairs = [both('iphone16-buena-1.jpg', 'N1-C1', 'integer', '7', '7')];
  const l = loteOf(pairs);
  const { local, cloud } = runs(pairs, flagsOf(l));
  const report = (r: { local: SetBRunRecord; cloud: SetBRunRecord }) => () => setBReport({ ...r, protocol: PROTOCOL, lote: l, parity: NO_PARITY });
  expect(report({ local: { ...local, cropFlags: { 'iphone16-buena-1.jpg': [false, true, false, false, false] } }, cloud })).toThrow(
    'B-local-2026-11-24-pc.json: las marcas de iphone16-buena-1.jpg ([false,true,false,false,false]) no son las del lote ' +
      '([false,false,false,false,false])');
  expect(report({ local, cloud: { ...cloud, cropFlags: {} } })).toThrow(
    'B-cloud-2026-11-24-pc.json: no guardó las marcas de revisión de iphone16-buena-1.jpg');
  expect(report({ local: { ...local, cropFlags: { ...local.cropFlags, 'motog32-mala-9.jpg': CLEAN } }, cloud })).toThrow(
    'B-local-2026-11-24-pc.json: motog32-mala-9.jpg no está en el lote');
});

it('setBReport compone las filas con las marcas con que leyó cada corrida', () => {
  const flags = [false, true, false, false, false];
  const pairs = [both('iphone16-buena-1.jpg', 'N1-C1', 'integer', '7', '7'), both('iphone16-buena-1.jpg', 'N1-C2', 'fraction', '3/4', '3/4')];
  // La foto la leyó solo la corrida de nube: sus marcas componen también las filas de las composiciones locales.
  const { local, cloud } = runs(pairs, { 'iphone16-buena-1.jpg': flags });
  const report = setBReport({
    local: { ...local, rows: [], cropFlags: {} }, cloud, protocol: PROTOCOL, lote: lote([lotePhoto('iphone16-buena-1.jpg', { cropFlags: flags })]), parity: NO_PARITY,
  });
  expect(report.compositions.cloud.medir.summary.byStatus).toMatchObject({ accepted: 1, needs_review: 1 });
  expect(report.compositions.local_nano_nano.medir.summary.byStatus).toMatchObject({ pending: 2 });
  // Con las dos corridas, el casillero 2 va a revisión en las tres composiciones.
  const both2 = setBReport({ local, cloud, protocol: PROTOCOL, lote: lote([lotePhoto('iphone16-buena-1.jpg', { cropFlags: flags })]), parity: NO_PARITY });
  for (const c of COMPOSITIONS) expect(both2.compositions[c].medir.summary.byStatus).toMatchObject({ accepted: 1, needs_review: 1 });
});

/** Las 9 fotos del iPhone que la web no refinó en el lote del 21 nov. */
const WEB_UNREFINED = ['buena-1', 'buena-37', 'mala-3', 'mala-8', 'mala-9', 'mala-15', 'mala-16', 'mala-25', 'mala-28'].map((s) => `iphone16-${s}.jpg`);
const ALL_FLAGGED = [true, true, true, true, true];

it('refinement: las 9 fotos del iPhone sin refinar de la web y las dos que cambian entre plataformas', () => {
  const over = EDGES.map((e, k) => (k === 1 ? { ...e, left: -1.2 } : e));
  const minimalLote = lote([
    ...WEB_UNREFINED.map((photo) => lotePhoto(photo, { refined: false, edges: over })),
    lotePhoto('iphone16-mala-10.jpg', { edges: over }),
    // Un borde a más de 1,0 mm en un casillero marcado no cuenta: ese recorte ya va a revisión.
    lotePhoto('motog32-buena-2.jpg', { cropFlags: [false, false, false, true, false], edges: EDGES.map((e, k) => (k === 3 ? { ...e, top: 1.3 } : e)) }),
    // Una foto que no es del conjunto B no entra.
    lotePhoto('iphone16-4.jpg', { refined: false }),
  ]);
  const parity = {
    kind: 'slip-parity',
    differences: [
      { field: 'boxFit', ios: '["box","slip","box","box","slip"]', photo: 'iphone16-5.jpg', web: '["box","box","box","box","slip"]' },
      { field: 'refined', ios: 'refined: 16 vertices, 0 rejected, boxes [1,2,4,5]', photo: 'iphone16-buena-1.jpg', web: 'not refined: too_few_vertices in pass 1, 0 vertices, boxes []' },
      { field: 'cropFlags', ios: '[false,false,false,false,false]', photo: 'iphone16-buena-1.jpg', web: '[true,true,true,true,true]' },
      { field: 'corners', ios: '1.4381 mm at box 1 BL', photo: 'iphone16-buena-1.jpg', web: '≤ 0.1 mm' },
      { field: 'refined', ios: 'not refined: too_few_vertices in pass 2, 0 vertices, boxes []', photo: 'iphone16-mala-10.jpg', web: 'refined: 16 vertices, 0 rejected, boxes [1,2,4,5]' },
      { field: 'cropFlags', ios: '[true,true,true,true,true]', photo: 'iphone16-mala-10.jpg', web: '[false,false,false,false,false]' },
      { field: 'corners', ios: '3.0122 mm at box 1 BL', photo: 'iphone16-mala-10.jpg', web: '≤ 0.1 mm' },
    ],
  };
  const { refinement } = setBReport({ ...runs([]), protocol: PROTOCOL, lote: minimalLote, parity });
  expect(Object.keys(refinement)).toEqual(['web', 'ios', 'differing', 'webRefinedUnflaggedOver1mm', 'fitCounts']);
  expect(refinement.web).toEqual({ photos: 11, refined: 2, notRefined: WEB_UNREFINED, unrefinedAllFlagged: true });
  expect(refinement.ios).toEqual({
    photos: 11,
    refined: 2,
    notRefined: [...WEB_UNREFINED.slice(1), 'iphone16-mala-10.jpg'],
    unrefinedAllFlagged: true,
  });
  expect(refinement.differing).toEqual([
    {
      photo: 'iphone16-buena-1.jpg',
      refinedOn: 'ios',
      web: { cropFlags: ALL_FLAGGED, worstCorner: '≤ 0.1 mm' },
      ios: { cropFlags: CLEAN, worstCorner: '1.4381 mm at box 1 BL' },
    },
    {
      photo: 'iphone16-mala-10.jpg',
      refinedOn: 'web',
      web: { cropFlags: CLEAN, worstCorner: '≤ 0.1 mm' },
      ios: { cropFlags: ALL_FLAGGED, worstCorner: '3.0122 mm at box 1 BL' },
    },
  ]);
  // Solo las refinadas en la web: las 9 sin refinar tienen el mismo borde, pero sus recortes ya van a revisión.
  expect(refinement.webRefinedUnflaggedOver1mm).toEqual([{ photo: 'iphone16-mala-10.jpg', boxes: [{ n: 2, edge: 'left', offsetMm: -1.2 }] }]);

  // Con los archivos reales del lote del 21 nov y la paridad de iOS del 22 nov.
  const real = (file: string): unknown => JSON.parse(readFileSync(new URL(`../../eval/results/${file}`, import.meta.url), 'utf8'));
  const fromFiles = setBReport({
    ...runs([]), protocol: PROTOCOL, lote: real('DB-crops-web-lote-2026-11-21.json'), parity: real('DB-crops-ios-parity-2026-11-22.json'),
  }).refinement;
  expect(fromFiles.web).toEqual({ photos: 160, refined: 151, notRefined: WEB_UNREFINED, unrefinedAllFlagged: true });
  expect(fromFiles.ios).toMatchObject({ photos: 160, refined: 151, unrefinedAllFlagged: true });
  expect(fromFiles.ios.notRefined).toEqual([...WEB_UNREFINED.slice(0, 5), 'iphone16-mala-10.jpg', ...WEB_UNREFINED.slice(5)].slice(1));
  expect(fromFiles.differing.map((d) => [d.photo, d.refinedOn, d.ios.worstCorner])).toEqual([
    ['iphone16-buena-1.jpg', 'ios', '1.4381 mm at box 1 BL'],
    ['iphone16-mala-10.jpg', 'web', '3.0122 mm at box 1 BL'],
  ]);
  expect(fromFiles.webRefinedUnflaggedOver1mm).toEqual([]);
  expect(fromFiles.fitCounts).toEqual({ box: 692, slip: 63, flagged: 0 });
});

it('byFit cuenta las filas por el ajuste del casillero (box o slip) según el lote, y fitCounts suma los casilleros de las fotos refinadas', () => {
  const pairs = ['iphone16-buena-1.jpg', 'iphone16-mala-1.jpg', 'motog32-buena-1.jpg'].flatMap((photo) => [
    both(photo, 'N1-C1', 'integer', '7', '7'),
    both(photo, 'N1-C2', 'fraction', '3/4', '3/4'),
  ]);
  const fitLote = lote([
    lotePhoto('iphone16-buena-1.jpg', { boxFit: ['box', 'slip', 'box', 'box', 'box'], cropFlags: [false, false, true, false, false] }),
    lotePhoto('iphone16-mala-1.jpg', { refined: false }),
    lotePhoto('motog32-buena-1.jpg'),
  ]);
  const report = reportOf(pairs, fitLote);
  // Recortes por sus bordes: buena-1 C1 y motog32 C1 y C2. Por la tira: buena-1 C2 y los dos de la foto sin refinar,
  // que van a revisión por eso.
  expect(report.compositions.cloud.medir.byFit).toEqual({
    box: { rows: 3, autoAccepted: 3, silentErrors: 0 },
    slip: { rows: 3, autoAccepted: 1, silentErrors: 0 },
  });
  expect(report.refinement.fitCounts).toEqual({ box: 9, slip: 1, flagged: 1 });
});

it('setBMarkdown tiene una fila por composición con medir, aceptados, errores silenciosos y cota', () => {
  const pairs = [
    ...SEAT1.map((photo) => both(photo, 'N1-C1', 'integer', '7', '7')),
    both('iphone16-buena-1.jpg', 'N1-C3', 'word', 'gato', 'gato'),
    both('motog32-mala-3.jpg', 'N3-C1', 'decimal', '0,5', '0,8'),
    both('iphone16-mala-1.jpg', 'N1-C5', 'integer', '', ''),
  ];
  const md = setBMarkdown(reportOf(pairs));
  const section = (title: string) => md.split('\n## ').find((s) => s.startsWith(`${title}\n`))!.split('\n');
  const tableRows = (title: string) => section(title).filter((l) => /^\| (local_nano_nano|local_nano_cloud|cloud) \|/.test(l));
  expect(section('medir')).toContain(
    '| Composición | Filas | Casilleros escritos | Filas aceptadas | Escritos aceptados | Errores silenciosos | Cota (3/n) | ' +
      'En blanco (aceptados en blanco) | Par igual e incorrecto |');
  expect(tableRows('medir')).toEqual([
    '| local_nano_nano | 6 | 2 | 5 (83.3%) | 1 | 0 | 300.0% (3/1) | 1 (1) | 0 |',
    '| local_nano_cloud | 6 | 2 | 5 (83.3%) | 1 | 0 | 300.0% (3/1) | 1 (1) | 0 |',
    '| cloud | 6 | 2 | 6 (100.0%) | 2 | 0 | 150.0% (3/2) | 1 (1) | 0 |',
  ]);
  expect(tableRows('ajuste')).toEqual([
    '| local_nano_nano | 1 | 1 | 1 (100.0%) | 1 | 1 | – | 0 (0) | 1 |',
    '| local_nano_cloud | 1 | 1 | 1 (100.0%) | 1 | 1 | – | 0 (0) | 1 |',
    '| cloud | 1 | 1 | 1 (100.0%) | 1 | 1 | – | 0 (0) | 1 |',
  ]);
  expect(md).toContain('`cloud` · ajuste · motog32-mala-3.jpg N3-C1: esperado «0,5», aceptado «0.8»');
  expect(md).toContain('B-local-2026-11-24-pc.json');
  expect(md.replace(/\n/g, ' ')).toContain(
    'con las reglas del producto: un recorte con borde impreso va a revisión, un `word` con una lectura de Nano nunca se ' +
      'acepta solo, un par del mismo modelo no se acepta, una fracción impropia sin parte entera (como 81/2) va a revisión, ' +
      'y no hay desempate.');
});
