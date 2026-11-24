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

/** The set C breakdowns: by number of digits of the box (or blank) and by crop fit. */
export const SET_C_BREAKDOWNS = ['byDigits', 'byFit'] as const;
export type SetCBreakdownKey = (typeof SET_C_BREAKDOWNS)[number];
const BREAKDOWN_TITLES: Record<SetCBreakdownKey, string> = {
  byDigits: 'digits of the box',
  byFit: 'crop fit (box: by its edges; slip: by the slip)',
};
const BLANK_KEY = 'blank';

/** A composition over the whole of set C: the counts of setBReport and its two breakdowns. */
export type SetCPartReport = PartCounts & Record<SetCBreakdownKey, Record<string, Breakdown>>;

/**
 * A /lab/set-c run, with what the report needs: the seed of the photos, the version of the crops that was read, the
 * boxes of each slip and, per photo, the review flags (`cropFlags`) and where each crop came from (`boxFit`), of the
 * refined version of the batch.
 */
export interface SetCRunRecord extends BenchRunRecord {
  seed: number;
  rectification: string;
  boxCount: number;
  cropFlags: Record<string, boolean[]>;
  boxFit: Record<string, BoxFit[]>;
}

/** A run in the report: that of RunInfo and what it actually read, the slips (photos) and the boxes (rows). */
export interface SetCRunInfo extends RunInfo { photos: number; boxes: number }

/**
 * The set C report: the fields of the set B report, except the refinement (there are no phone photos to compare with
 * iOS) and the breakdowns set C does not have: phone and light (it is synthetic), instrument and style, and type
 * (everything is an integer). It adds, instead, the breakdown by digits of the box. Without parts: nothing was tuned
 * with set C, everything is measured. Without choices without a letter: it has no choices.
 */
export interface SetCReport {
  seed: number;
  runs: { local: SetCRunInfo; cloud: SetCRunInfo };
  compositions: Record<Composition, SetCPartReport>;
}

/**
 * That the run is a set C run with its recipe, read with the `refined` crops of slips of SET_C_BOX_COUNT boxes, and
 * that it saved the flags and the fit of the crops of each photo it read. Otherwise, it throws.
 */
function checkRun(run: SetCRunRecord, recipe: RecipeId): void {
  const name = runFileName(run);
  if (run.set !== 'C' || run.recipe !== recipe) throw new Error(`${name}: it is not a set C run with recipe ${recipe}`);
  if (run.rectification !== 'refined' || run.boxCount !== SET_C_BOX_COUNT) {
    throw new Error(
      `${name}: it was read with ${run.rectification} and slips of ${run.boxCount} boxes; the report requires refined and ${SET_C_BOX_COUNT}`,
    );
  }
  for (const [field, what] of [['cropFlags', 'the review flags'], ['boxFit', 'the fit of the crops']] as const) {
    const byPhoto = run[field] as Record<string, unknown> | null;
    if (typeof byPhoto !== 'object' || byPhoto === null) throw new Error(`${name}: it did not save ${what} (${field})`);
    for (const sheet of new Set(run.rows.map((r) => r.sheet))) {
      if (!Object.hasOwn(byPhoto, sheet)) throw new Error(`${name}: it did not save ${what} (${field}) of ${sheet}`);
    }
  }
}

/** RunInfo, with the slips and the boxes the run read. */
function setCRunInfo(run: SetCRunRecord): SetCRunInfo {
  return { ...runInfo(run), photos: new Set(run.rows.map((r) => r.sheet)).size, boxes: run.rows.length };
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, k) => x === b[k]);
}

/**
 * The set C report, derived without rounding from the two runs, the local one and the cloud one, which have to be of the
 * same seed (the same photos) and, in the photos both read, of the same crops (the same flags and the same fit). The
 * rows are composed as in set B (composeRows) with those flags; what is expected comes from each row. Throws if a run
 * does not pass checkRun or if the two did not read the same thing.
 */
export function setCReport(input: { local: SetCRunRecord; cloud: SetCRunRecord }): SetCReport {
  const { local, cloud } = input;
  checkRun(local, 'local');
  checkRun(cloud, 'cloud');
  if (local.seed !== cloud.seed) throw new Error(`the runs are of seeds ${local.seed} (local) and ${cloud.seed} (cloud)`);
  for (const photo of Object.keys(local.cropFlags).filter((p) => Object.hasOwn(cloud.cropFlags, p))) {
    const same = sameList(local.cropFlags[photo], cloud.cropFlags[photo]) &&
      sameList(local.boxFit[photo] ?? [], cloud.boxFit[photo] ?? []);
    if (!same) throw new Error(`${photo}: the runs did not read the same crops (different flags or fit)`);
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
      // Without the refined version, the crop came from the QR homography: from the slip.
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
 * The report as Markdown, to read: the figures formatted, taken from the report as they are. How many slips and boxes
 * each run read comes from the run; from the plan, only what the plan fixes (SET_C_SLIPS slips of SET_C_BOX_COUNT).
 */
export function setCMarkdown(report: SetCReport): string {
  const { seed, runs, compositions } = report;
  const run = (r: SetCRunInfo) =>
    `\`${r.file}\` (${plural(r.photos, 'slip', 'slips')} and ${plural(r.boxes, 'box', 'boxes')} read, started ` +
    `${r.startedAt}, ${r.calls} calls, ${r.failures} failures)`;
  const lines = [
    '# Set C: report',
    '',
    `Synthetic: the plan for seed ${seed} has ${SET_C_SLIPS} slips of ${SET_C_BOX_COUNT} integer boxes, and`,
    '/lab/set-c generates their photos with single EMNIST digits (NIST SD19) composed by code on the printed slip.',
    'It is not children\'s handwriting and it has no fractions, decimals or words.',
    'The whole set is the measured part: no instruction or threshold was tuned with it.',
    `Runs: local ${run(runs.local)}; cloud ${run(runs.cloud)}.`,
    '',
    'The three compositions use the same readings, with the product rules: a crop with a printed edge goes to',
    'review, a pair from the same model is not accepted, and there is no tiebreak.',
    '',
    ...COMPOSITIONS.map((c) => `- \`${c}\`: ${COMPOSITION_TEXT[c]}.`),
    '',
    'Row: one box in its photo (one photo per slip). Upper bound: rule of three (3/n) over the accepted written boxes,',
    'only with 0 silent errors.',
    '',
    '| Composition | Rows | Written boxes | Accepted rows | Accepted written | Silent errors | Upper bound (3/n) | ' +
      'Blank (accepted blank) | Equal wrong pair |',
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
      (e) => `- \`${c}\` · ${e.photo} ${e.boxId}: expected "${e.expected}", accepted ${e.got === null ? '(blank)' : `"${e.got}"`}`,
    ),
  );
  lines.push('', '## Silent errors', '', ...(silent.length > 0 ? silent : ['None.']));
  lines.push('', '## Breakdowns', '', 'In each cell: accepted rows / rows · silent errors.');
  for (const key of SET_C_BREAKDOWNS) {
    lines.push('', `### By ${BREAKDOWN_TITLES[key]}`, '', `| | ${COMPOSITIONS.join(' | ')} |`, `|---|${COMPOSITIONS.map(() => '---|').join('')}`);
    for (const value of Object.keys(compositions[COMPOSITIONS[0]][key])) {
      lines.push(`| ${value} | ${COMPOSITIONS.map((c) => breakdownCell(compositions[c][key][value])).join(' | ')} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}
