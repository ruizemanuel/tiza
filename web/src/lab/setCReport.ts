import { normalizeAnswer, type EvalRow } from '@tiza/shared';
import type { RecipeId } from '../ai/readSlip';
import type { BoxFit } from '../imaging/boxFit';
import { percent, runFileName, type BenchRunRecord } from './benchRecord';
import { SET_C_BOX_COUNT, SET_C_SLIPS } from './setC';
import {
  COMPOSITIONS,
  COMPOSITION_TEXT,
  boundText,
  breakdownCell,
  composeRows,
  partCounts,
  runInfo,
  type Breakdown,
  type Composition,
  type PartCounts,
  type ReportItem,
  type RunInfo,
} from './setBReport';

/** Los desgloses del conjunto C: por cantidad de cifras del casillero (o en blanco) y por ajuste del recorte. */
export const SET_C_BREAKDOWNS = ['byDigits', 'byFit'] as const;
export type SetCBreakdownKey = (typeof SET_C_BREAKDOWNS)[number];
const BREAKDOWN_TITLES: Record<SetCBreakdownKey, string> = {
  byDigits: 'cifras del casillero',
  byFit: 'ajuste del recorte (box: por sus bordes; slip: por la tira)',
};
const BLANK_KEY = 'blanco';

/** Una composición sobre todo el conjunto C: las cuentas de setBReport y sus dos desgloses. */
export type SetCPartReport = PartCounts & Record<SetCBreakdownKey, Record<string, Breakdown>>;

/**
 * Una corrida de /lab/set-c, con lo que el informe necesita: la semilla de las fotos, la versión de los recortes que se
 * leyó, los casilleros de cada tira y, por foto, las marcas de revisión (`cropFlags`) y de dónde salió cada recorte
 * (`boxFit`), de la versión refinada del lote.
 */
export interface SetCRunRecord extends BenchRunRecord {
  seed: number;
  rectification: string;
  boxCount: number;
  cropFlags: Record<string, boolean[]>;
  boxFit: Record<string, BoxFit[]>;
}

/** Una corrida en el informe: lo de RunInfo y lo que leyó de verdad, las tiras (fotos) y los casilleros (filas). */
export interface SetCRunInfo extends RunInfo { photos: number; boxes: number }

/**
 * El informe del conjunto C: los campos del informe del conjunto B, salvo el refinado (no hay fotos de teléfono que
 * comparar con iOS) y los desgloses que el conjunto C no tiene: teléfono y luz (es sintético), instrumento y estilo, y
 * tipo (todo es entero). Suma, en cambio, el desglose por cifras del casillero. Sin partes: nada se ajustó con el
 * conjunto C, todo se mide. Sin opciones sin letra: no tiene opciones.
 */
export interface SetCReport {
  seed: number;
  runs: { local: SetCRunInfo; cloud: SetCRunInfo };
  compositions: Record<Composition, SetCPartReport>;
}

/**
 * Que la corrida sea del conjunto C con su receta, leída con los recortes `refined` de tiras de SET_C_BOX_COUNT
 * casilleros, y que guarde las marcas y el ajuste de los recortes de cada foto que leyó. Si no, lanza.
 */
function checkRun(run: SetCRunRecord, recipe: RecipeId): void {
  const name = runFileName(run);
  if (run.set !== 'C' || run.recipe !== recipe) throw new Error(`${name}: no es una corrida del conjunto C con la receta ${recipe}`);
  if (run.rectification !== 'refined' || run.boxCount !== SET_C_BOX_COUNT) {
    throw new Error(
      `${name}: se leyó con ${run.rectification} y tiras de ${run.boxCount} casilleros; el informe pide refined y ${SET_C_BOX_COUNT}`,
    );
  }
  for (const [field, what] of [['cropFlags', 'las marcas de revisión'], ['boxFit', 'el ajuste de los recortes']] as const) {
    const byPhoto = run[field] as Record<string, unknown> | null;
    if (typeof byPhoto !== 'object' || byPhoto === null) throw new Error(`${name}: no guardó ${what} (${field})`);
    for (const sheet of new Set(run.rows.map((r) => r.sheet))) {
      if (!Object.hasOwn(byPhoto, sheet)) throw new Error(`${name}: no guardó ${what} (${field}) de ${sheet}`);
    }
  }
}

/** RunInfo, con las tiras y los casilleros que la corrida leyó. */
function setCRunInfo(run: SetCRunRecord): SetCRunInfo {
  return { ...runInfo(run), photos: new Set(run.rows.map((r) => r.sheet)).size, boxes: run.rows.length };
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, k) => x === b[k]);
}

/**
 * El informe del conjunto C, derivado sin redondeos de las dos corridas, la local y la de nube, que tienen que ser de la
 * misma semilla (las mismas fotos) y, en las fotos que leyeron las dos, de los mismos recortes (las mismas marcas y el
 * mismo ajuste). Las filas se componen como en el conjunto B (composeRows) con esas marcas; lo esperado sale de cada
 * fila. Lanza si una corrida no pasa checkRun o si las dos no leyeron lo mismo.
 */
export function setCReport(input: { local: SetCRunRecord; cloud: SetCRunRecord }): SetCReport {
  const { local, cloud } = input;
  checkRun(local, 'local');
  checkRun(cloud, 'cloud');
  if (local.seed !== cloud.seed) throw new Error(`las corridas son de las semillas ${local.seed} (local) y ${cloud.seed} (nube)`);
  for (const photo of Object.keys(local.cropFlags).filter((p) => Object.hasOwn(cloud.cropFlags, p))) {
    const same = sameList(local.cropFlags[photo], cloud.cropFlags[photo]) &&
      sameList(local.boxFit[photo] ?? [], cloud.boxFit[photo] ?? []);
    if (!same) throw new Error(`${photo}: las corridas no leyeron los mismos recortes (marcas o ajuste distintos)`);
  }
  const cropFlags = new Map([...Object.entries(cloud.cropFlags), ...Object.entries(local.cropFlags)]);
  const boxFit = new Map([...Object.entries(cloud.boxFit), ...Object.entries(local.boxFit)]);
  const seeds: Record<SetCBreakdownKey, string[]> = { byDigits: ['1', '2', '3', BLANK_KEY], byFit: ['box', 'slip'] };

  const describe = (row: EvalRow): ReportItem<SetCBreakdownKey> => {
    const blank = normalizeAnswer(row.type, row.expected).kind === 'blank';
    const n = Number(/-C([1-9][0-9]*)$/.exec(row.boxId)?.[1] ?? 0);
    return {
      row,
      blank,
      // Sin la versión refinada, el recorte salió de la homografía de los QR: de la tira.
      keys: { byDigits: blank ? BLANK_KEY : String(row.expected.trim().length), byFit: boxFit.get(row.sheet)?.[n - 1] ?? 'slip' },
    };
  };
  const compositions = {} as SetCReport['compositions'];
  for (const c of COMPOSITIONS) compositions[c] = partCounts(composeRows(local.rows, cloud.rows, c, cropFlags).map(describe), seeds);
  return { seed: local.seed, runs: { local: setCRunInfo(local), cloud: setCRunInfo(cloud) }, compositions };
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * El informe en Markdown, para leer: las cifras con formato, sacadas del informe tal cual. Cuántas tiras y casilleros
 * leyó cada corrida sale de la corrida; del plan, solo lo que el plan fija (SET_C_SLIPS tiras de SET_C_BOX_COUNT).
 */
export function setCMarkdown(report: SetCReport): string {
  const { seed, runs, compositions } = report;
  const run = (r: SetCRunInfo) =>
    `\`${r.file}\` (${plural(r.photos, 'tira', 'tiras')} y ${plural(r.boxes, 'casillero', 'casilleros')} leídos, inicio ` +
    `${r.startedAt}, ${r.calls} llamadas, ${r.failures} fallas)`;
  const lines = [
    '# Conjunto C: informe',
    '',
    `Sintético: el plan de la semilla ${seed} tiene ${SET_C_SLIPS} tiras de ${SET_C_BOX_COUNT} casilleros enteros, y`,
    '/lab/set-c genera sus fotos con cifras sueltas de EMNIST (NIST SD19) compuestas por código sobre la tira impresa.',
    'No es letra de chicos y no tiene fracciones, decimales ni palabras.',
    'Todo el conjunto es la parte que se mide: con él no se ajustó ninguna instrucción ni ningún umbral.',
    `Corridas: local ${run(runs.local)}; nube ${run(runs.cloud)}.`,
    '',
    'Las tres composiciones usan las mismas lecturas, con las reglas del producto: un recorte con borde impreso va a',
    'revisión, un par del mismo modelo no se acepta, y no hay desempate.',
    '',
    ...COMPOSITIONS.map((c) => `- \`${c}\`: ${COMPOSITION_TEXT[c]}.`),
    '',
    'Fila: un casillero en su foto (una foto por tira). Cota: regla de tres (3/n) sobre los casilleros escritos',
    'aceptados, solo con 0 errores silenciosos.',
    '',
    '| Composición | Filas | Casilleros escritos | Filas aceptadas | Escritos aceptados | Errores silenciosos | Cota (3/n) | ' +
      'En blanco (aceptados en blanco) | Par igual e incorrecto |',
    '|---|---|---|---|---|---|---|---|---|',
    ...COMPOSITIONS.map((c) => {
      const p = compositions[c];
      const accepted = `${p.summary.autoAccepted} (${percent(p.summary.autoAccepted, p.rows)})`;
      return `| ${c} | ${p.rows} | ${p.writtenBoxes} | ${accepted} | ${p.acceptedBoxes} | ${p.silentErrors.length} | ${boundText(p)} | ` +
        `${p.blankBoxes.boxes} (${p.blankBoxes.acceptedBlank}) | ${p.summary.sharedWrongValues} |`;
    }),
  ];
  const silent = COMPOSITIONS.flatMap((c) =>
    compositions[c].silentErrors.map(
      (e) => `- \`${c}\` · ${e.photo} ${e.boxId}: esperado «${e.expected}», aceptado ${e.got === null ? '(en blanco)' : `«${e.got}»`}`,
    ),
  );
  lines.push('', '## Errores silenciosos', '', ...(silent.length > 0 ? silent : ['Ninguno.']));
  lines.push('', '## Desgloses', '', 'En cada celda: filas aceptadas / filas · errores silenciosos.');
  for (const key of SET_C_BREAKDOWNS) {
    lines.push('', `### Por ${BREAKDOWN_TITLES[key]}`, '', `| | ${COMPOSITIONS.join(' | ')} |`, `|---|${COMPOSITIONS.map(() => '---|').join('')}`);
    for (const value of Object.keys(compositions[COMPOSITIONS[0]][key])) {
      lines.push(`| ${value} | ${COMPOSITIONS.map((c) => breakdownCell(compositions[c][key][value])).join(' | ')} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}
