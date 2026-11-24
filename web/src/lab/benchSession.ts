import type { ModelClient } from '../ai/modelClient';
import type { RecipeId } from '../ai/readSlip';
import {
  describe,
  downloadBeforeOverwrite,
  downloadJson,
  downloadsAtEnd,
  resumeRecord,
  runFileName,
  type BenchRunRecord,
} from './benchRecord';
import { runBench, type BenchProgress, type BenchSlip } from './runBench';

/** A run that is saved slip by slip. `stopped`: device_timeouts if it was cut short because Gemini Nano stopped responding. */
export interface SavedRunRecord extends BenchRunRecord { stopped: BenchProgress['stopped'] }

/** Where the progress of a run is saved in this browser. */
export function progressKey(set: string, recipe: string): string {
  return `tiza.lab.bench.${set}.${recipe}`;
}

/** Saves the progress of the run; false if the browser does not allow it (no space, or storage blocked). */
export function saveProgress(record: SavedRunRecord): boolean {
  try {
    localStorage.setItem(progressKey(record.set, record.recipe), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** The saved progress of a run, or null if there is none or it cannot be read. */
export function loadProgress(set: string, recipe: RecipeId): unknown {
  try {
    const text = localStorage.getItem(progressKey(set, recipe));
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Runs `slips` with the recipe, tiebreak, models and pause of `start`, skipping the sheets `start` already has, and
 * returns the final record. `start` is the saved run being continued (`resumed`) or a new one without rows.
 * At the start, after each slip and at the end, the record (start plus what was read, with resumeRecord) is saved in
 * localStorage (progressKey) and reported through `onRecord`, together with whether it could be saved. A new run first
 * downloads the saved progress it is about to overwrite, if it has rows. An exception stays in the record (`error`),
 * with the slips completed. At the end, a continued run and one cut short because Gemini Nano stopped responding
 * download themselves (downloadsAtEnd). Used by the batch mode of /lab/slip and /lab/set-c.
 */
export async function runSaved<T extends SavedRunRecord>(input: {
  start: T;
  resumed: boolean;
  slips: BenchSlip[];
  getClient: () => Promise<ModelClient>;
  onRecord: (record: T, saved: boolean) => void;
  onProgress: (text: string) => void;
}): Promise<T> {
  const { start, resumed } = input;
  // The latest that finished: if the run is cut short, the record keeps the completed slips and the error.
  let latest: BenchProgress = { rows: [], failures: [], calls: 0, stopped: null };
  const publish = (finishedAt: string | null, error: string | null): T => {
    const current = { ...resumeRecord(start, latest), finishedAt, error, stopped: latest.stopped };
    input.onRecord(current, saveProgress(current));
    return current;
  };

  if (!resumed) {
    const old = downloadBeforeOverwrite(loadProgress(start.set, start.recipe), progressKey(start.set, start.recipe));
    if (old) downloadJson(old.fileName, old.data);
  }
  let last = publish(null, null);
  try {
    const client = await input.getClient();
    latest = await runBench(client, input.slips, {
      recipe: start.recipe,
      arbiter: start.arbiter,
      models: { ...start.models },
      pauseS: start.pauseS,
      skip: new Set(start.rows.map((r) => r.sheet)),
      onProgress: input.onProgress,
      onSlipDone: (partial) => {
        latest = partial;
        publish(null, null);
      },
    });
    last = publish(new Date().toISOString(), null);
  } catch (e) {
    last = publish(new Date().toISOString(), describe(e));
  }
  if (downloadsAtEnd(resumed, last)) downloadJson(runFileName(last), last);
  return last;
}
