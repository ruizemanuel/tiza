import { normalizeAnswer, summarizeRun, type AnswerType, type EquivalenceOptions, type EvalRow, type EvalSummary } from '@tiza/shared';
import type { CloudModels, RecipeId } from '../ai/readSlip';
import type { BenchFailure, BenchProgress } from './runBench';

/**
 * Cloud models selectable for each reader in the /lab benches (/lab/set-a and the batch mode of /lab/slip).
 * `gemini-3.1-flash-lite` was added on 17 Nov: it answered through AI Logic when `gemini-3.8-flash` and `gemini-4-hydrogen` did not.
 * The product's pair (20 Nov; views swapped on 21 Nov) is in CLOUD_MODELS: `gemini-3.1-flash-lite` reads the boxes view and `gemini-3.5-flash-lite` the reversed view.
 * `gemini-3.8-flash` and `gemini-4-hydrogen` stay as optional extras.
 */
export const MODEL_CHOICES = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
/** Default pause between slips, in seconds, by recipe. */
export const DEFAULT_PAUSE_S: Record<RecipeId, number> = { local: 0, cloud: 13 };
/** The transcription is what is measured: a fraction equivalent to the expected one does not count as a hit (batch mode of /lab/slip). */
export const LAB_EQUIVALENCE: EquivalenceOptions = { acceptEquivalentFractions: false };

/** The controls of a bench run. */
export interface RunSettingsValue {
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  pauseS: number;
  device: string;
}

/** The JSON of a bench run. Each page adds its own fields. */
export interface BenchRunRecord {
  set: string;
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  equivalence: EquivalenceOptions;
  device: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null; // the message if the run was cut short by an exception
  pauseS: number;
  calls: number;
  rows: EvalRow[];
  summary: EvalSummary;
  failures: BenchFailure[];
}

export function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** YYYY-MM-DD in local time. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** YYYY-MM-DD-HHMM in local time. */
export function localStamp(d: Date): string {
  return `${localDate(d)}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** `<set>-<recipe>[-arbiter]-<local date>-<device>.json`. */
export function runFileName(r: Pick<BenchRunRecord, 'set' | 'recipe' | 'arbiter' | 'startedAt' | 'device'>): string {
  const device = r.device.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'no-device';
  return `${r.set}-${r.recipe}${r.arbiter ? '-arbiter' : ''}-${localDate(new Date(r.startedAt))}-${device}.json`;
}

/**
 * A saved run, continued: adds the rows, failures and calls of what was read afterwards, and summarizes again with its
 * equivalence. A sheet that was already in the saved run is not repeated: its new rows and failures are left out (its
 * calls are added, because they were made). The rest (recipe, start, device and what each page adds) is the saved
 * run's.
 */
export function resumeRecord<T extends BenchRunRecord>(saved: T, progress: BenchProgress): T {
  const sheets = new Set(saved.rows.map((r) => r.sheet));
  const rows = [...saved.rows, ...progress.rows.filter((r) => !sheets.has(r.sheet))];
  return {
    ...saved,
    calls: saved.calls + progress.calls,
    rows,
    summary: summarizeRun(rows, saved.equivalence),
    failures: [...saved.failures, ...progress.failures.filter((f) => !sheets.has(f.sheet))],
  };
}

/**
 * What has to be downloaded before a new run overwrites the progress saved at `key`: the saved record, if it has any
 * row, under the usual name (runFileName; if that cannot be built, `<key>.json`). null if there is nothing to lose.
 */
export function downloadBeforeOverwrite(saved: unknown, key: string): { fileName: string; data: unknown } | null {
  const r = saved as Partial<BenchRunRecord> | null;
  if (typeof r !== 'object' || r === null || !Array.isArray(r.rows) || r.rows.length === 0) return null;
  try {
    return { fileName: runFileName(r as BenchRunRecord), data: r };
  } catch {
    return { fileName: `${key}.json`, data: r };
  }
}

/**
 * Whether a run downloads itself when it ends: the one that continued a saved run, and the one cut short because
 * Gemini Nano stopped responding (its progress does not stay only in the browser).
 */
export function downloadsAtEnd(resumed: boolean, progress: Pick<BenchProgress, 'stopped'>): boolean {
  return resumed || progress.stopped === 'device_timeouts';
}

/** Downloads `text` as a file of type `type`. Browser only. */
export function downloadText(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads `data` as JSON indented by 2. Browser only. */
export function downloadJson(fileName: string, data: unknown): void {
  downloadText(fileName, JSON.stringify(data, null, 2), 'application/json');
}

export function canonical(type: AnswerType, raw: string): string {
  const n = normalizeAnswer(type, raw);
  return n.kind === 'value' ? n.canonical : n.kind === 'blank' ? '(blank)' : '(invalid)';
}

export function percent(part: number, whole: number): string {
  return whole === 0 ? '–' : `${((100 * part) / whole).toFixed(1)}%`;
}
