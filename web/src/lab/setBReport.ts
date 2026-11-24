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
 * The three ways of reading set B, all with the same readings from one local run and one cloud run (D9): the local
 * recipe with its two Nano readings; the local recipe with reading 2 in the cloud (what planSlip builds with
 * `reading2: 'cloud'`), without extra calls; and the cloud recipe.
 */
export type Composition = 'local_nano_nano' | 'local_nano_cloud' | 'cloud';
export const COMPOSITIONS: readonly Composition[] = ['local_nano_nano', 'local_nano_cloud', 'cloud'];
export const COMPOSITION_ROLES: Record<Composition, [ReaderRole, ReaderRole]> = {
  local_nano_nano: ['nano:per_box', 'nano:boxes_view'],
  local_nano_cloud: ['nano:per_box', 'cloud:boxes_view'],
  cloud: ['cloud:boxes_view', 'cloud:boxes_view_reversed'],
};
export const COMPOSITION_TEXT: Record<Composition, string> = {
  local_nano_nano: 'local recipe: Nano per box + Nano with the view',
  local_nano_cloud: 'local recipe with reading 2 in the cloud: Nano per box + the cloud with the view',
  cloud: 'cloud recipe: one model with the view + another with the reversed view',
};

/** The parts of the protocol: the published number comes from `medir`; `ajuste` is reported (D8). */
export type Part = 'medir' | 'ajuste';
export const PARTS: readonly Part[] = ['medir', 'ajuste'];

/** The statuses that summarizeRun counts as accepted without the teacher. */
const AUTO_ACCEPTED: readonly BoxStatus[] = ['accepted', 'blank', 'arbitrated'];
/** The n of the box in its identifier, `N<seat>-C<n>`. */
const BOX_NUMBER = /-C([1-9][0-9]*)$/;
const NO_LETTER = 'no_letter';
/** Boxes of each set B slip. */
const SET_B_BOX_COUNT = 5;
const EDGE_NAMES = ['left', 'right', 'top', 'bottom'] as const;
type Edge = (typeof EDGE_NAMES)[number];

export const BREAKDOWNS = ['byPhone', 'byLight', 'byInstrument', 'byStyle', 'byType', 'byFit'] as const;
export type BreakdownKey = (typeof BREAKDOWNS)[number];
const BREAKDOWN_TITLES: Record<BreakdownKey, string> = {
  byPhone: 'phone',
  byLight: 'light',
  byInstrument: 'instrument',
  byStyle: 'style',
  byType: 'type',
  byFit: 'crop fit (box: by its edges; slip: by the slip)',
};

export interface Breakdown { rows: number; autoAccepted: number; silentErrors: number }
export interface SilentError { photo: string; boxId: string; expected: string; got: string | null }

/**
 * The counts of a composition in a part. `summary`: summarizeRun with the lab's equivalence (its `sharedWrongValues`
 * measures the independence of the pair). `rows`: rows (one box in one photo). `writtenBoxes`: distinct written boxes,
 * those the protocol does not expect blank (spec §10). `acceptedBoxes`: the distinct written ones with some row
 * accepted without the teacher. `upperBound`: 3 / acceptedBoxes (rule of three), only without silent errors and with
 * some written box accepted; otherwise null. `blankBoxes`: the distinct ones the protocol expects blank, and how many
 * have some row accepted blank. `summary`, `rows` and the breakdowns count all rows.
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
 * A composition in a part of set B: its counts (PartCounts) and the rows by phone, light, instrument, style, type and
 * crop fit (`refined.boxFit` of the batch).
 */
export interface PartReport extends PartCounts {
  byPhone: Record<string, Breakdown>;
  byLight: Record<string, Breakdown>;
  byInstrument: Record<string, Breakdown>;
  byStyle: Record<string, Breakdown>;
  byType: Record<string, Breakdown>;
  byFit: Record<string, Breakdown>;
}

/** The set B photos on a platform: how many, how many were refined, which were not, and whether the unrefined ones have all their crops to review. */
export interface PlatformRefinement { photos: number; refined: number; notRefined: string[]; unrefinedAllFlagged: boolean }
/** One side of a photo that refines on one platform and not on the other: its flags and its worst corner (`corners` of the parity). */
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
 * A batch mode run of /lab/slip, with what the report needs to know about its crops: the version that was read
 * (`rectification`), the boxes of each slip and, per photo, the review flags with which each box was resolved.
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

/** What the report uses of the refined version of each photo in the batch. */
interface LoteCrop { refined: boolean; boxFit: BoxFit[]; cropFlags: boolean[]; boxEdges: BoxEdges | null }

/** A difference of `DB-crops-ios-parity-*.json`: the field and the value of each platform, as text. */
interface ParityDifference { photo: string; field: string; web: string; ios: string }

/** A row composed with what is known about its box (`blank`: the protocol expects it blank) and its value in each breakdown. */
export interface ReportItem<K extends string> { row: EvalRow; blank: boolean; keys: Record<K, string> }

/** A set B row, with the part of its slip and whether it is a choice without a letter. */
interface Item extends ReportItem<BreakdownKey> { part: string; noLetter: boolean }

/**
 * The rows of a composition. One for each box of each photo that either of the two runs read (first in the order of the
 * local one, then those only the cloud one read), with their readings of the two roles of the composition and the
 * status resolveBox gives them with the product rules: a crop with a printed edge goes to review (`cropFlags` of the
 * photo, at the position of the n of the box; without that flag, it counts as flagged), a `word` with a Nano reading is
 * not accepted on its own, a pair from the same model is not accepted, an improper fraction without a whole part (like
 * 81/2) goes to review, and there is no tiebreak. If one of the two readings is missing (its call failed, or that run
 * did not read the photo), the box stays pending.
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
 * That the run is a set B run with its recipe, read with the `refined` crops of slips of SET_B_BOX_COUNT boxes, with
 * the review flags of each photo it read, and that those flags are those of the refined version of the batch: the
 * report counts the same slips that were read. Otherwise, it throws.
 */
function checkRun(run: SetBRunRecord, recipe: RecipeId, lote: Map<string, LoteCrop>): void {
  const name = runFileName(run);
  if (run.set !== 'B' || run.recipe !== recipe) throw new Error(`${name}: it is not a set B run with recipe ${recipe}`);
  if (run.rectification !== 'refined' || run.boxCount !== SET_B_BOX_COUNT) {
    throw new Error(
      `${name}: it was read with ${run.rectification} and slips of ${run.boxCount} boxes; the report requires refined and ${SET_B_BOX_COUNT}`,
    );
  }
  if (typeof run.cropFlags !== 'object' || run.cropFlags === null) throw new Error(`${name}: it did not save the review flags (cropFlags)`);
  for (const sheet of new Set(run.rows.map((r) => r.sheet))) {
    if (!Object.hasOwn(run.cropFlags, sheet)) throw new Error(`${name}: it did not save the review flags of ${sheet}`);
  }
  for (const [photo, flags] of Object.entries(run.cropFlags)) {
    const crop = lote.get(photo);
    if (!crop) throw new Error(`${name}: ${photo} is not in the batch`);
    if (!sameFlags(flags, crop.cropFlags)) {
      throw new Error(`${name}: the flags of ${photo} (${JSON.stringify(flags)}) are not those of the batch (${JSON.stringify(crop.cropFlags)})`);
    }
  }
}

export function runInfo(run: BenchRunRecord): RunInfo {
  return { file: runFileName(run), startedAt: run.startedAt, calls: run.calls, failures: run.failures.length };
}

/** The photos of the batch (the JSON of batchFile), in their order. Without the refined version: not refined, without flags or fits. */
function lotePhotos(lote: unknown): Map<string, LoteCrop> {
  const photos = (lote as { photos?: unknown } | null)?.photos;
  if (!Array.isArray(photos)) throw new Error('the batch has no list of photos (photos)');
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
  if (!Array.isArray(differences)) throw new Error('the parity has no list of differences (differences)');
  return differences as ParityDifference[];
}

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}

function isAccepted(row: EvalRow): boolean {
  return AUTO_ACCEPTED.includes(row.state.status);
}

/**
 * The counts of a part, and a breakdown for each key of `seeds`, in its order. Each breakdown starts with the values
 * of its key at zero, so that all of them have the same keys in the same order.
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

/** The measured edge furthest from its place in a box, or null if none was measured. */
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
 * The refinement of the set B photos of the batch. The web, from the batch; iOS, the same as the web except where the
 * parity has the field `refined` (it refines if its text starts with "refined") or `cropFlags` (the iOS flags).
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
 * The set B report, derived without rounding from the two runs, the protocol, the batch
 * (`eval/results/DB-crops-web-lote-*.json`) and the iOS parity (`eval/results/DB-crops-ios-parity-*.json`). The rows
 * are composed with the review flags each run read with, which have to be those of the refined version of the batch
 * (checkRun); the fit of each crop and the refinement come from the batch. Throws if a run does not pass checkRun, or
 * if a row is not of a protocol box in a photo of the batch.
 *
 * An accepted choice without a letter, blank too, is already a silent error of summarizeRun (setB.test): it does not
 * need to be added up separately.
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
  // Those of the two runs are equal to those of the batch (checkRun).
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
    if (!box) throw new Error(`${row.sheet} ${row.boxId}: the box is not in the set B protocol`);
    const meta = photoMeta(row.sheet);
    if (!meta) throw new Error(`${row.sheet}: it is not the name of a set B photo (<phone>-<light>-<seat>.jpg)`);
    const crop = lote.get(row.sheet);
    if (!crop) throw new Error(`${row.sheet}: the photo is not in the batch`);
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
        // Without the refined version, the crop came from the QR homography: from the slip.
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

/** The upper bound to read: "33.3% (3/9)", or "–" without a bound. */
export function boundText(p: Pick<PartCounts, 'upperBound' | 'acceptedBoxes'>): string {
  return p.upperBound === null ? '–' : `${(100 * p.upperBound).toFixed(1)}% (3/${p.acceptedBoxes})`;
}

/** A cell of a breakdown: accepted rows / rows · silent errors. */
export function breakdownCell(b: Breakdown | undefined): string {
  return b === undefined ? '–' : `${b.autoAccepted}/${b.rows} · ${b.silentErrors} err.`;
}

function flagsText(flags: boolean[]): string {
  return `${count(flags, true)}/${flags.length} crops to review`;
}

/** The report as Markdown, to read: the figures formatted, taken from the report as they are. */
export function setBMarkdown(report: SetBReport): string {
  const { runs, compositions, noLetter, refinement } = report;
  const run = (r: RunInfo) => `\`${r.file}\` (started ${r.startedAt}, ${r.calls} calls, ${r.failures} failures)`;
  const lines = [
    '# Set B: report',
    '',
    'Handwriting: one person, by hand, on the printed slips of the protocol (`eval/sets/B/protocol.json`).',
    `Runs: local ${run(runs.local)}; cloud ${run(runs.cloud)}.`,
    '',
    'The three compositions use the same readings, with the product rules: a crop with a printed edge goes to',
    'review, a `word` with a Nano reading is never accepted on its own, a pair from the same model is not accepted, an',
    'improper fraction without a whole part (like 81/2) goes to review, and there is no tiebreak.',
    '',
    ...COMPOSITIONS.map((c) => `- \`${c}\`: ${COMPOSITION_TEXT[c]}.`),
    '',
    'Row: one box in one photo. Written boxes: those the protocol does not expect blank, each one counted once.',
    'Upper bound: rule of three (3/n) over the written boxes with some accepted row, only with 0 silent errors.',
    'Blank: the boxes the protocol expects blank, and how many were accepted blank in some photo.',
    'Accepted rows count all rows.',
    'Equal wrong pair: rows whose two readings gave the same wrong value.',
  ];
  for (const part of PARTS) {
    lines.push(
      '',
      `## ${part}`,
      '',
      part === 'medir' ? 'The measured part: the published number comes from here.' : 'Reported; it was not used to tune instructions.',
      '',
      '| Composition | Rows | Written boxes | Accepted rows | Accepted written | Silent errors | Upper bound (3/n) | ' +
        'Blank (accepted blank) | Equal wrong pair |',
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
        (e) => `- \`${c}\` · ${part} · ${e.photo} ${e.boxId}: expected "${e.expected}", accepted ${e.got === null ? '(blank)' : `"${e.got}"`}`,
      ),
    ),
  );
  lines.push('', '## Silent errors', '', ...(silent.length > 0 ? silent : ['None.']));

  lines.push(
    '',
    '## Choices without a letter',
    '',
    'In both parts. Every value accepted in a choice without a letter, blank included, is a silent error.',
    '',
    '| Composition | Rows | Accepted | Silent errors |',
    '|---|---|---|---|',
    ...COMPOSITIONS.map((c) => `| ${c} | ${noLetter[c].rows} | ${noLetter[c].accepted} | ${noLetter[c].silent} |`),
  );

  lines.push('', '## Breakdowns of medir', '', 'In each cell: accepted rows / rows · silent errors.');
  for (const key of BREAKDOWNS) {
    lines.push('', `### By ${BREAKDOWN_TITLES[key]}`, '', `| | ${COMPOSITIONS.join(' | ')} |`, `|---|${COMPOSITIONS.map(() => '---|').join('')}`);
    for (const value of Object.keys(compositions[COMPOSITIONS[0]].medir[key])) {
      lines.push(`| ${value} | ${COMPOSITIONS.map((c) => breakdownCell(compositions[c].medir[key][value])).join(' | ')} |`);
    }
  }

  const { web, ios, differing, webRefinedUnflaggedOver1mm, fitCounts } = refinement;
  const platformRow = (name: string, p: PlatformRefinement) =>
    `| ${name} | ${p.photos} | ${p.refined} | ${p.notRefined.length} | ${p.unrefinedAllFlagged ? 'yes' : 'no'} |`;
  lines.push(
    '',
    '## Crop refinement',
    '',
    '| Platform | Photos | Refined | Not refined | Of those not refined, with all crops to review |',
    '|---|---|---|---|---|',
    platformRow('web', web),
    platformRow('ios', ios),
    '',
    `Not refined on the web: ${web.notRefined.join(', ') || 'none'}.`,
    `Not refined on iOS: ${ios.notRefined.join(', ') || 'none'}.`,
    '',
    'Refined on one platform and not on the other:',
    '',
    ...(differing.length > 0
      ? differing.map(
        (d) =>
          `- ${d.photo}: refined on ${d.refinedOn} · web: ${flagsText(d.web.cropFlags)}, worst corner ${d.web.worstCorner ?? '–'} · ` +
          `ios: ${flagsText(d.ios.cropFlags)}, worst corner ${d.ios.worstCorner ?? '–'}`,
      )
      : ['None.']),
    '',
    `Refined on the web with an unflagged box and an edge measured over ${R2_MAX_EDGE_OFFSET_MM.toFixed(1)} mm:`,
    '',
    ...(webRefinedUnflaggedOver1mm.length > 0
      ? webRefinedUnflaggedOver1mm.map((p) => `- ${p.photo}: ${p.boxes.map((b) => `box ${b.n}, edge ${b.edge} at ${b.offsetMm.toFixed(2)} mm`).join('; ')}`)
      : ['None.']),
    '',
    `Boxes of the photos refined on the web: ${fitCounts.box} by their edges (box), ${fitCounts.slip} by the slip (slip), ` +
      `${fitCounts.flagged} to review (cropFlags).`,
  );
  return `${lines.join('\n')}\n`;
}
