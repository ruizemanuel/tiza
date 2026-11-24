import {
  ANSWER_TYPES,
  normalizeAnswer,
  resolveBox,
  summarizeRun,
  type AnswerType,
  type BoxStatus,
  type EvalRow,
  type EvalSummary,
  type ReaderRole,
  type Reading,
} from '@tiza/shared';
import type { RecipeId } from '../ai/readSlip';
import type { BoxEdgeOffsets, BoxEdges } from '../imaging/boxEdges';
import type { BoxFit } from '../imaging/boxFit';
import { LAB_EQUIVALENCE, percent, runFileName, type BenchRunRecord } from './benchRecord';
import { R2_MAX_EDGE_OFFSET_MM, type BatchPhoto } from './photoBatch';
import { expectedFromProtocol, photoMeta, type SetBProtocol } from './setB';

/**
 * Las tres maneras de leer el conjunto B, todas con las mismas lecturas de una corrida local y una de nube (D9): la
 * receta local con sus dos lecturas de Nano; la receta local con la lectura 2 en la nube (lo que planSlip arma con
 * `reading2: 'cloud'`), sin llamadas extra; y la receta de nube.
 */
export type Composition = 'local_nano_nano' | 'local_nano_cloud' | 'cloud';
export const COMPOSITIONS: readonly Composition[] = ['local_nano_nano', 'local_nano_cloud', 'cloud'];
export const COMPOSITION_ROLES: Record<Composition, [ReaderRole, ReaderRole]> = {
  local_nano_nano: ['nano:per_box', 'nano:boxes_view'],
  local_nano_cloud: ['nano:per_box', 'cloud:boxes_view'],
  cloud: ['cloud:boxes_view', 'cloud:boxes_view_reversed'],
};
export const COMPOSITION_TEXT: Record<Composition, string> = {
  local_nano_nano: 'receta local: Nano por casillero + Nano con la vista',
  local_nano_cloud: 'receta local con la lectura 2 en la nube: Nano por casillero + la nube con la vista',
  cloud: 'receta de nube: un modelo con la vista + otro con la vista invertida',
};

/** Las partes del protocolo: de `medir` sale el número que se publica; `ajuste` se informa (D8). */
export type Part = 'medir' | 'ajuste';
export const PARTS: readonly Part[] = ['medir', 'ajuste'];

/** Los estados que summarizeRun cuenta como aceptados sin docente. */
const AUTO_ACCEPTED: readonly BoxStatus[] = ['accepted', 'blank', 'arbitrated'];
/** El n del casillero en su identificador, `N<N.º>-C<n>`. */
const BOX_NUMBER = /-C([1-9][0-9]*)$/;
const NO_LETTER = 'no_letter';
/** Casilleros de cada tira del conjunto B. */
const SET_B_BOX_COUNT = 5;
const EDGE_NAMES = ['left', 'right', 'top', 'bottom'] as const;
type Edge = (typeof EDGE_NAMES)[number];

export const BREAKDOWNS = ['byPhone', 'byLight', 'byInstrument', 'byStyle', 'byType', 'byFit'] as const;
export type BreakdownKey = (typeof BREAKDOWNS)[number];
const BREAKDOWN_TITLES: Record<BreakdownKey, string> = {
  byPhone: 'teléfono',
  byLight: 'luz',
  byInstrument: 'instrumento',
  byStyle: 'estilo',
  byType: 'tipo',
  byFit: 'ajuste del recorte (box: por sus bordes; slip: por la tira)',
};

export interface Breakdown { rows: number; autoAccepted: number; silentErrors: number }
export interface SilentError { photo: string; boxId: string; expected: string; got: string | null }

/**
 * Las cuentas de una composición en una parte. `summary`: summarizeRun con la equivalencia del laboratorio (su
 * `sharedWrongValues` mide la independencia del par). `rows`: filas (un casillero en una foto). `writtenBoxes`:
 * casilleros escritos distintos, los que el protocolo no espera en blanco (spec §10). `acceptedBoxes`: los escritos
 * distintos con alguna fila aceptada sin docente. `upperBound`: 3 / acceptedBoxes (regla de tres), solo sin errores
 * silenciosos y con algún casillero escrito aceptado; si no, null. `blankBoxes`: los distintos que el protocolo espera
 * en blanco, y cuántos tienen alguna fila aceptada en blanco. `summary`, `rows` y los desgloses cuentan todas las filas.
 */
export interface PartCounts {
  summary: EvalSummary;
  rows: number;
  writtenBoxes: number;
  acceptedBoxes: number;
  upperBound: number | null;
  blankBoxes: { boxes: number; acceptedBlank: number };
  silentErrors: SilentError[];
}

/**
 * Una composición en una parte del conjunto B: sus cuentas (PartCounts) y las filas por teléfono, luz, instrumento,
 * estilo, tipo y ajuste del recorte (`refined.boxFit` del lote).
 */
export interface PartReport extends PartCounts {
  byPhone: Record<string, Breakdown>;
  byLight: Record<string, Breakdown>;
  byInstrument: Record<string, Breakdown>;
  byStyle: Record<string, Breakdown>;
  byType: Record<string, Breakdown>;
  byFit: Record<string, Breakdown>;
}

/** Las fotos del conjunto B en una plataforma: cuántas, cuántas se refinaron, cuáles no, y si las no refinadas tienen todos sus recortes a revisión. */
export interface PlatformRefinement { photos: number; refined: number; notRefined: string[]; unrefinedAllFlagged: boolean }
/** Un lado de una foto que refina en una plataforma y no en la otra: sus marcas y su peor esquina (`corners` de la paridad). */
export interface RefinementSide { cropFlags: boolean[]; worstCorner: string | null }

export interface RefinementReport {
  web: PlatformRefinement;
  ios: PlatformRefinement;
  differing: { photo: string; refinedOn: 'web' | 'ios'; web: RefinementSide; ios: RefinementSide }[];
  webRefinedUnflaggedOver1mm: { photo: string; boxes: { n: number; edge: Edge; offsetMm: number }[] }[];
  fitCounts: { box: number; slip: number; flagged: number };
}

export interface RunInfo { file: string; startedAt: string; calls: number; failures: number }

/**
 * Una corrida del modo lote de /lab/slip, con lo que el informe necesita saber de sus recortes: la versión que se leyó
 * (`rectification`), los casilleros de cada tira y, por foto, las marcas de revisión con que se resolvió cada casillero.
 */
export interface SetBRunRecord extends BenchRunRecord {
  rectification: string;
  boxCount: number;
  cropFlags: Record<string, boolean[]>;
}

export interface SetBReport {
  runs: { local: RunInfo; cloud: RunInfo };
  compositions: Record<Composition, Record<Part, PartReport>>;
  noLetter: Record<Composition, { rows: number; accepted: number; silent: number }>;
  refinement: RefinementReport;
}

/** Lo que el informe usa de la versión refinada de cada foto del lote. */
interface LoteCrop { refined: boolean; boxFit: BoxFit[]; cropFlags: boolean[]; boxEdges: BoxEdges | null }

/** Una diferencia de `DB-crops-ios-parity-*.json`: el campo y el valor de cada plataforma, como texto. */
interface ParityDifference { photo: string; field: string; web: string; ios: string }

/** Una fila compuesta con lo que se sabe de su casillero (`blank`: el protocolo lo espera en blanco) y su valor en cada desglose. */
export interface ReportItem<K extends string> { row: EvalRow; blank: boolean; keys: Record<K, string> }

/** Una fila del conjunto B, con la parte de su tira y si es una opción sin letra. */
interface Item extends ReportItem<BreakdownKey> { part: string; noLetter: boolean }

/**
 * Las filas de una composición. Una por cada casillero de cada foto que leyó alguna de las dos corridas (primero en el
 * orden de la local, después los que solo leyó la de nube), con sus lecturas de los dos roles de la composición y el
 * estado que les da resolveBox con las reglas del producto: un recorte con borde impreso va a revisión (`cropFlags` de
 * la foto, en la posición del n del casillero; sin esa marca, cuenta como marcado), un `word` con una lectura de Nano no
 * se acepta solo, un par del mismo modelo no se acepta, una fracción impropia sin parte entera (como 81/2) va a
 * revisión, y no hay desempate. Si falta una de las dos lecturas (su llamada falló, o esa corrida no leyó la foto), el
 * casillero queda pendiente.
 */
export function composeRows(
  local: EvalRow[],
  cloud: EvalRow[],
  composition: Composition,
  cropFlags: ReadonlyMap<string, boolean[]>,
): EvalRow[] {
  const roles: readonly ReaderRole[] = COMPOSITION_ROLES[composition];
  const byKey = new Map<string, { row: EvalRow; readings: Reading[] }>();
  for (const row of [...local, ...cloud]) {
    const key = `${row.sheet}/${row.boxId}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { row, readings: [] };
      byKey.set(key, entry);
    }
    entry.readings.push(...row.readings.filter((r) => roles.includes(r.readerId)));
  }
  return [...byKey.values()].map(({ row, readings }) => {
    const n = Number(BOX_NUMBER.exec(row.boxId)?.[1] ?? 0);
    const cropFlagged = cropFlags.get(row.sheet)?.[n - 1] !== false;
    const state = resolveBox(row.type, readings, { arbiterAutoAccept: false }, { cropFlagged, retriesExhausted: false });
    return { sheet: row.sheet, boxId: row.boxId, type: row.type, expected: row.expected, readings, state };
  });
}

function sameFlags(a: readonly boolean[], b: readonly boolean[]): boolean {
  return a.length === b.length && a.every((f, k) => f === b[k]);
}

/**
 * Que la corrida sea del conjunto B con su receta, leída con los recortes `refined` de tiras de SET_B_BOX_COUNT
 * casilleros, con las marcas de revisión de cada foto que leyó, y que esas marcas sean las de la versión refinada del
 * lote: el informe cuenta las mismas tiras que se leyeron. Si no, lanza.
 */
function checkRun(run: SetBRunRecord, recipe: RecipeId, lote: Map<string, LoteCrop>): void {
  const name = runFileName(run);
  if (run.set !== 'B' || run.recipe !== recipe) throw new Error(`${name}: no es una corrida del conjunto B con la receta ${recipe}`);
  if (run.rectification !== 'refined' || run.boxCount !== SET_B_BOX_COUNT) {
    throw new Error(
      `${name}: se leyó con ${run.rectification} y tiras de ${run.boxCount} casilleros; el informe pide refined y ${SET_B_BOX_COUNT}`,
    );
  }
  if (typeof run.cropFlags !== 'object' || run.cropFlags === null) throw new Error(`${name}: no guardó las marcas de revisión (cropFlags)`);
  for (const sheet of new Set(run.rows.map((r) => r.sheet))) {
    if (!Object.hasOwn(run.cropFlags, sheet)) throw new Error(`${name}: no guardó las marcas de revisión de ${sheet}`);
  }
  for (const [photo, flags] of Object.entries(run.cropFlags)) {
    const crop = lote.get(photo);
    if (!crop) throw new Error(`${name}: ${photo} no está en el lote`);
    if (!sameFlags(flags, crop.cropFlags)) {
      throw new Error(`${name}: las marcas de ${photo} (${JSON.stringify(flags)}) no son las del lote (${JSON.stringify(crop.cropFlags)})`);
    }
  }
}

export function runInfo(run: BenchRunRecord): RunInfo {
  return { file: runFileName(run), startedAt: run.startedAt, calls: run.calls, failures: run.failures.length };
}

/** Las fotos del lote (el JSON de batchFile), en su orden. Sin la versión refinada, sin refinar, sin marcas ni ajustes. */
function lotePhotos(lote: unknown): Map<string, LoteCrop> {
  const photos = (lote as { photos?: unknown } | null)?.photos;
  if (!Array.isArray(photos)) throw new Error('el lote no tiene la lista de fotos (photos)');
  return new Map(
    (photos as Pick<BatchPhoto, 'photo' | 'refined'>[]).map(({ photo, refined: r }) => [
      photo,
      r
        ? { refined: r.refinement.refined, boxFit: r.boxFit, cropFlags: r.cropFlags, boxEdges: r.boxEdges }
        : { refined: false, boxFit: [], cropFlags: [], boxEdges: null },
    ]),
  );
}

function parityDifferences(parity: unknown): ParityDifference[] {
  const differences = (parity as { differences?: unknown } | null)?.differences;
  if (!Array.isArray(differences)) throw new Error('la paridad no tiene la lista de diferencias (differences)');
  return differences as ParityDifference[];
}

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}

function isAccepted(row: EvalRow): boolean {
  return AUTO_ACCEPTED.includes(row.state.status);
}

/**
 * Las cuentas de una parte, y un desglose por cada clave de `seeds`, en su orden. Cada desglose empieza con los valores
 * de su clave en cero, para que todos tengan las mismas claves en el mismo orden.
 */
export function partCounts<K extends string>(
  items: ReportItem<K>[],
  seeds: Record<K, string[]>,
): PartCounts & Record<K, Record<string, Breakdown>> {
  const rows = items.map((i) => i.row);
  const summary = summarizeRun(rows, LAB_EQUIVALENCE);
  const silent = new Set(summary.silentErrors.map((e) => `${e.sheet}/${e.boxId}`));
  const written = items.filter((i) => !i.blank).map((i) => i.row);
  const blank = items.filter((i) => i.blank).map((i) => i.row);
  const distinctBoxes = (rs: EvalRow[]) => new Set(rs.map((r) => r.boxId)).size;
  const acceptedBoxes = distinctBoxes(written.filter(isAccepted));
  const breakdown = (key: K): Record<string, Breakdown> => {
    const table: Record<string, Breakdown> = Object.fromEntries(seeds[key].map((k) => [k, { rows: 0, autoAccepted: 0, silentErrors: 0 }]));
    for (const { row, keys } of items) {
      const b = (table[keys[key]] ??= { rows: 0, autoAccepted: 0, silentErrors: 0 });
      b.rows++;
      if (isAccepted(row)) b.autoAccepted++;
      if (silent.has(`${row.sheet}/${row.boxId}`)) b.silentErrors++;
    }
    return table;
  };
  const counts: PartCounts = {
    summary,
    rows: rows.length,
    writtenBoxes: distinctBoxes(written),
    acceptedBoxes,
    upperBound: summary.silentErrors.length === 0 && acceptedBoxes > 0 ? 3 / acceptedBoxes : null,
    blankBoxes: { boxes: distinctBoxes(blank), acceptedBlank: distinctBoxes(blank.filter((r) => isAccepted(r) && r.state.blank)) },
    silentErrors: summary.silentErrors.map((e) => ({ photo: e.sheet, boxId: e.boxId, expected: e.expected, got: e.got })),
  };
  const breakdowns = Object.fromEntries((Object.keys(seeds) as K[]).map((key) => [key, breakdown(key)]));
  return { ...counts, ...(breakdowns as Record<K, Record<string, Breakdown>>) };
}

/** El borde medido más lejos de su lugar en un casillero, o null si no se midió ninguno. */
function worstEdge(offsets: BoxEdgeOffsets): { edge: Edge; offsetMm: number } | null {
  let worst: { edge: Edge; offsetMm: number } | null = null;
  for (const edge of EDGE_NAMES) {
    const v = offsets[edge];
    if (v !== null && (worst === null || Math.abs(v) > Math.abs(worst.offsetMm))) worst = { edge, offsetMm: v };
  }
  return worst;
}

function count<T>(xs: T[], value: T): number {
  return xs.filter((x) => x === value).length;
}

/**
 * El refinado de las fotos del conjunto B del lote. La web, del lote; iOS, igual a la web salvo donde la paridad trae
 * el campo `refined` (refina si su texto empieza con «refined») o `cropFlags` (las marcas de iOS).
 */
function refinementReport(lote: Map<string, LoteCrop>, differences: ParityDifference[]): RefinementReport {
  const difference = (photo: string, field: string) => differences.find((d) => d.photo === photo && d.field === field);
  const photos = [...lote]
    .filter(([photo]) => photoMeta(photo) !== null)
    .map(([photo, web]) => {
      const refined = difference(photo, 'refined');
      const flags = difference(photo, 'cropFlags');
      const ios = {
        refined: refined ? refined.ios.startsWith('refined') : web.refined,
        cropFlags: flags ? (JSON.parse(flags.ios) as boolean[]) : web.cropFlags,
      };
      return { photo, web, ios, corners: difference(photo, 'corners') };
    });
  const platform = (side: 'web' | 'ios'): PlatformRefinement => {
    const notRefined = photos.filter((p) => !p[side].refined);
    return {
      photos: photos.length,
      refined: photos.length - notRefined.length,
      notRefined: notRefined.map((p) => p.photo),
      unrefinedAllFlagged: notRefined.every((p) => p[side].cropFlags.every((f) => f)),
    };
  };
  const refinedOnWeb = photos.filter((p) => p.web.refined);
  return {
    web: platform('web'),
    ios: platform('ios'),
    differing: photos
      .filter((p) => p.web.refined !== p.ios.refined)
      .map((p) => ({
        photo: p.photo,
        refinedOn: p.ios.refined ? 'ios' : 'web',
        web: { cropFlags: p.web.cropFlags, worstCorner: p.corners?.web ?? null },
        ios: { cropFlags: p.ios.cropFlags, worstCorner: p.corners?.ios ?? null },
      })),
    webRefinedUnflaggedOver1mm: refinedOnWeb.flatMap(({ photo, web }) => {
      const boxes = (web.boxEdges?.boxes ?? []).flatMap((offsets, k) => {
        const worst = worstEdge(offsets);
        const over = worst !== null && Math.abs(worst.offsetMm) > R2_MAX_EDGE_OFFSET_MM;
        return web.cropFlags[k] === false && over ? [{ n: k + 1, ...worst }] : [];
      });
      return boxes.length > 0 ? [{ photo, boxes }] : [];
    }),
    fitCounts: {
      box: count(refinedOnWeb.flatMap((p) => p.web.boxFit), 'box'),
      slip: count(refinedOnWeb.flatMap((p) => p.web.boxFit), 'slip'),
      flagged: count(refinedOnWeb.flatMap((p) => p.web.cropFlags), true),
    },
  };
}

/**
 * El informe del conjunto B, derivado sin redondeos de las dos corridas, el protocolo, el lote
 * (`eval/results/DB-crops-web-lote-*.json`) y la paridad con iOS (`eval/results/DB-crops-ios-parity-*.json`). Las
 * filas se componen con las marcas de revisión con que leyó cada corrida, que tienen que ser las de la versión refinada
 * del lote (checkRun); el ajuste de cada recorte y el refinado salen del lote. Lanza si una corrida no pasa checkRun, o
 * si una fila no es de un casillero del protocolo en una foto del lote.
 *
 * Una opción sin letra aceptada, también en blanco, ya es un error silencioso de summarizeRun (setB.test): no hace
 * falta sumarla aparte.
 */
export function setBReport(input: {
  local: SetBRunRecord;
  cloud: SetBRunRecord;
  protocol: SetBProtocol;
  lote: unknown;
  parity: unknown;
}): SetBReport {
  const { local, cloud, protocol } = input;
  const lote = lotePhotos(input.lote);
  checkRun(local, 'local', lote);
  checkRun(cloud, 'cloud', lote);
  const differences = parityDifferences(input.parity);
  const boxes = new Map(expectedFromProtocol(protocol).boxes.map((b) => [b.id, b]));
  const slips = new Map(protocol.slips.map((s) => [s.seat, s]));
  // Las de las dos corridas son iguales a las del lote (checkRun).
  const cropFlags = new Map([...Object.entries(cloud.cropFlags), ...Object.entries(local.cropFlags)]);
  const seeds: Record<BreakdownKey, string[]> = {
    byPhone: ['iphone16', 'motog32'],
    byLight: ['buena', 'mala'],
    byInstrument: distinct(protocol.slips.map((s) => s.instrument)),
    byStyle: distinct(protocol.slips.map((s) => s.style)),
    byType: [...ANSWER_TYPES],
    byFit: ['box', 'slip'],
  };

  const describe = (row: EvalRow): Item => {
    const box = boxes.get(row.boxId);
    if (!box) throw new Error(`${row.sheet} ${row.boxId}: el casillero no está en el protocolo del conjunto B`);
    const meta = photoMeta(row.sheet);
    if (!meta) throw new Error(`${row.sheet}: no es el nombre de una foto del conjunto B (<teléfono>-<luz>-<N.º>.jpg)`);
    const crop = lote.get(row.sheet);
    if (!crop) throw new Error(`${row.sheet}: la foto no está en el lote`);
    const slip = slips.get(box.seat)!;
    return {
      row,
      part: box.split ?? '',
      blank: normalizeAnswer(box.type as AnswerType, box.expected).kind === 'blank',
      noLetter: box.note === NO_LETTER,
      keys: {
        byPhone: meta.phone,
        byLight: meta.light,
        byInstrument: slip.instrument,
        byStyle: slip.style,
        byType: row.type,
        // Sin la versión refinada, el recorte salió de la homografía de los QR: de la tira.
        byFit: crop.boxFit[box.n - 1] ?? 'slip',
      },
    };
  };

  const compositions = {} as SetBReport['compositions'];
  const noLetter = {} as SetBReport['noLetter'];
  for (const c of COMPOSITIONS) {
    const items = composeRows(local.rows, cloud.rows, c, cropFlags).map(describe);
    compositions[c] = {
      medir: partCounts(items.filter((i) => i.part === 'medir'), seeds),
      ajuste: partCounts(items.filter((i) => i.part === 'ajuste'), seeds),
    };
    const s = summarizeRun(items.filter((i) => i.noLetter).map((i) => i.row), LAB_EQUIVALENCE);
    noLetter[c] = { rows: s.n, accepted: s.autoAccepted, silent: s.silentErrors.length };
  }
  return { runs: { local: runInfo(local), cloud: runInfo(cloud) }, compositions, noLetter, refinement: refinementReport(lote, differences) };
}

/** La cota para leer: «33.3% (3/9)», o «–» sin cota. */
export function boundText(p: Pick<PartCounts, 'upperBound' | 'acceptedBoxes'>): string {
  return p.upperBound === null ? '–' : `${(100 * p.upperBound).toFixed(1)}% (3/${p.acceptedBoxes})`;
}

/** Una celda de un desglose: filas aceptadas / filas · errores silenciosos. */
export function breakdownCell(b: Breakdown | undefined): string {
  return b === undefined ? '–' : `${b.autoAccepted}/${b.rows} · ${b.silentErrors} err.`;
}

function flagsText(flags: boolean[]): string {
  return `${count(flags, true)}/${flags.length} recortes a revisión`;
}

/** El informe en Markdown, para leer: las cifras con formato, sacadas del informe tal cual. */
export function setBMarkdown(report: SetBReport): string {
  const { runs, compositions, noLetter, refinement } = report;
  const run = (r: RunInfo) => `\`${r.file}\` (inicio ${r.startedAt}, ${r.calls} llamadas, ${r.failures} fallas)`;
  const lines = [
    '# Conjunto B: informe',
    '',
    'Letra: una sola persona, a mano, en las tiras impresas del protocolo (`eval/sets/B/protocol.json`).',
    `Corridas: local ${run(runs.local)}; nube ${run(runs.cloud)}.`,
    '',
    'Las tres composiciones usan las mismas lecturas, con las reglas del producto: un recorte con borde impreso va a',
    'revisión, un `word` con una lectura de Nano nunca se acepta solo, un par del mismo modelo no se acepta, una',
    'fracción impropia sin parte entera (como 81/2) va a revisión, y no hay desempate.',
    '',
    ...COMPOSITIONS.map((c) => `- \`${c}\`: ${COMPOSITION_TEXT[c]}.`),
    '',
    'Fila: un casillero en una foto. Casilleros escritos: los que el protocolo no espera en blanco, cada uno una vez.',
    'Cota: regla de tres (3/n) sobre los casilleros escritos con alguna fila aceptada, solo con 0 errores silenciosos.',
    'En blanco: los casilleros que el protocolo espera en blanco, y cuántos se aceptaron en blanco en alguna foto. Las',
    'filas aceptadas cuentan todas las filas. Par igual e incorrecto: filas cuyas dos lecturas dieron el mismo valor',
    'incorrecto.',
  ];
  for (const part of PARTS) {
    lines.push(
      '',
      `## ${part}`,
      '',
      part === 'medir' ? 'La parte que se mide: de acá sale el número que se publica.' : 'Se informa; no se usó para ajustar instrucciones.',
      '',
      '| Composición | Filas | Casilleros escritos | Filas aceptadas | Escritos aceptados | Errores silenciosos | Cota (3/n) | ' +
        'En blanco (aceptados en blanco) | Par igual e incorrecto |',
      '|---|---|---|---|---|---|---|---|---|',
      ...COMPOSITIONS.map((c) => {
        const p = compositions[c][part];
        const accepted = `${p.summary.autoAccepted} (${percent(p.summary.autoAccepted, p.rows)})`;
        const blank = `${p.blankBoxes.boxes} (${p.blankBoxes.acceptedBlank})`;
        return `| ${c} | ${p.rows} | ${p.writtenBoxes} | ${accepted} | ${p.acceptedBoxes} | ${p.silentErrors.length} | ${boundText(p)} | ${blank} | ` +
          `${p.summary.sharedWrongValues} |`;
      }),
    );
  }

  const silent = COMPOSITIONS.flatMap((c) =>
    PARTS.flatMap((part) =>
      compositions[c][part].silentErrors.map(
        (e) => `- \`${c}\` · ${part} · ${e.photo} ${e.boxId}: esperado «${e.expected}», aceptado ${e.got === null ? '(en blanco)' : `«${e.got}»`}`,
      ),
    ),
  );
  lines.push('', '## Errores silenciosos', '', ...(silent.length > 0 ? silent : ['Ninguno.']));

  lines.push(
    '',
    '## Opciones sin letra',
    '',
    'En las dos partes. Todo valor aceptado en una opción sin letra, blanco incluido, es un error silencioso.',
    '',
    '| Composición | Filas | Aceptadas | Errores silenciosos |',
    '|---|---|---|---|',
    ...COMPOSITIONS.map((c) => `| ${c} | ${noLetter[c].rows} | ${noLetter[c].accepted} | ${noLetter[c].silent} |`),
  );

  lines.push('', '## Desgloses de medir', '', 'En cada celda: filas aceptadas / filas · errores silenciosos.');
  for (const key of BREAKDOWNS) {
    lines.push('', `### Por ${BREAKDOWN_TITLES[key]}`, '', `| | ${COMPOSITIONS.join(' | ')} |`, `|---|${COMPOSITIONS.map(() => '---|').join('')}`);
    for (const value of Object.keys(compositions[COMPOSITIONS[0]].medir[key])) {
      lines.push(`| ${value} | ${COMPOSITIONS.map((c) => breakdownCell(compositions[c].medir[key][value])).join(' | ')} |`);
    }
  }

  const { web, ios, differing, webRefinedUnflaggedOver1mm, fitCounts } = refinement;
  const platformRow = (name: string, p: PlatformRefinement) =>
    `| ${name} | ${p.photos} | ${p.refined} | ${p.notRefined.length} | ${p.unrefinedAllFlagged ? 'sí' : 'no'} |`;
  lines.push(
    '',
    '## Refinado de los recortes',
    '',
    '| Plataforma | Fotos | Refinadas | Sin refinar | Las sin refinar, con todos los recortes a revisión |',
    '|---|---|---|---|---|',
    platformRow('web', web),
    platformRow('ios', ios),
    '',
    `Sin refinar en la web: ${web.notRefined.join(', ') || 'ninguna'}.`,
    `Sin refinar en iOS: ${ios.notRefined.join(', ') || 'ninguna'}.`,
    '',
    'Refina una plataforma y la otra no:',
    '',
    ...(differing.length > 0
      ? differing.map(
        (d) =>
          `- ${d.photo}: refina ${d.refinedOn} · web: ${flagsText(d.web.cropFlags)}, peor esquina ${d.web.worstCorner ?? '–'} · ` +
          `ios: ${flagsText(d.ios.cropFlags)}, peor esquina ${d.ios.worstCorner ?? '–'}`,
      )
      : ['Ninguna.']),
    '',
    `Refinadas en la web con un casillero sin marca y un borde medido a más de ${R2_MAX_EDGE_OFFSET_MM.toFixed(1)} mm:`,
    '',
    ...(webRefinedUnflaggedOver1mm.length > 0
      ? webRefinedUnflaggedOver1mm.map((p) => `- ${p.photo}: ${p.boxes.map((b) => `casillero ${b.n}, borde ${b.edge} a ${b.offsetMm.toFixed(2)} mm`).join('; ')}`)
      : ['Ninguna.']),
    '',
    `Casilleros de las fotos refinadas en la web: ${fitCounts.box} por sus bordes (box), ${fitCounts.slip} por la tira (slip), ` +
      `${fitCounts.flagged} a revisión (cropFlags).`,
  );
  return `${lines.join('\n')}\n`;
}
