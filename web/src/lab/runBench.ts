import { resolveBox, type AnswerType, type EvalRow } from '@tiza/shared';
import { isDeviceTimeout, type ModelClient } from '../ai/modelClient';
import { arbitrateBox, readSlip, type CloudModels, type ReaderFailure, type RecipeId, type SlipToRead } from '../ai/readSlip';

/**
 * A virtual slip of the bench: its boxes with what is expected, and what is sent to be read. `cropFlags`: per box, in
 * the same order, whether its crop shows a printed edge; resolveBox sends it to review, as in the product.
 */
export interface BenchSlip {
  sheet: string;
  index: number; // from 1, within the sheet
  boxes: { id: string; expected: string; type: AnswerType }[]; // in the order of toRead.boxes
  cropFlags: boolean[];
  toRead: SlipToRead;
}

/** A reader failure with its sheet, its slip and, if it is of a single box, its identifier. */
export interface BenchFailure extends ReaderFailure {
  sheet: string;
  slip: number;
  slipBoxIds: string[];
  boxId?: string;
}

/** `stopped`: `device_timeouts` if the run was cut short because Gemini Nano stopped responding; otherwise, null. */
export interface BenchProgress {
  rows: EvalRow[];
  failures: BenchFailure[];
  calls: number;
  stopped: 'device_timeouts' | null;
}

/**
 * `skip`: sheets that are not read (those of a saved run that is being continued). `stopAfterDeviceTimeouts`: how many
 * consecutive Gemini Nano timeouts cut the run short (DEVICE_TIMEOUTS_TO_STOP by default).
 */
export interface BenchOptions {
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  pauseS: number;
  skip?: ReadonlySet<string>;
  stopAfterDeviceTimeouts?: number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (text: string) => void;
  onSlipDone?: (progress: BenchProgress) => void;
}

/**
 * Consecutive Gemini Nano timeouts that cut a run short. A hung Chrome session does not respond again until the tab is
 * reloaded, and each call waits ON_DEVICE_TIMEOUT_MS (120 s) before failing.
 */
export const DEVICE_TIMEOUTS_TO_STOP = 3;

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Splits the items, in their order, into `ceil(n / maxSize)` groups of sizes as even as possible,
 * the largest first: 21 with 5 gives 5-4-4-4-4. This way no slip ends up with a single box, whose view
 * would be identical to its crop.
 */
export function balancedGroups<T>(items: readonly T[], maxSize: number): T[][] {
  const count = Math.ceil(items.length / maxSize);
  const groups: T[][] = [];
  let start = 0;
  for (let g = 0; g < count; g++) {
    const size = Math.floor(items.length / count) + (g < items.length % count ? 1 : 0);
    groups.push(items.slice(start, start + size));
    start += size;
  }
  return groups;
}

/**
 * Runs a recipe over the slips, except the sheets in `skip`, in series, with a single client. Waits `pauseS` seconds
 * between one slip and the next, and before each arbiter call; the wait does not count in any `ms`. Each box
 * is resolved with the printed-edge flag of its crop (`cropFlags`). With `arbiter`, it breaks ties with `arbitrateBox`
 * only for the boxes that stay `disputed` and resolves again with `arbiterAutoAccept: true`; without `arbiter` there are no
 * arbiter calls and the policy is `arbiterAutoAccept: false`.
 *
 * Hung Gemini Nano: it counts the consecutive timeouts of the Nano calls (an answer, or any other
 * failure, resets it to zero). On reaching `stopAfterDeviceTimeouts`, the Nano calls left in that slip fail without
 * being sent and the run ends with `stopped: 'device_timeouts'`, without the slips that had some timeout of that
 * streak (even if they were already reported with `onSlipDone`): they lack readings because of the hang, and when
 * continued they are read again.
 */
export async function runBench(client: ModelClient, slips: BenchSlip[], opts: BenchOptions): Promise<BenchProgress> {
  const sleep = opts.sleep ?? wait;
  const policy = { arbiterAutoAccept: opts.arbiter };
  const limit = opts.stopAfterDeviceTimeouts ?? DEVICE_TIMEOUTS_TO_STOP;
  const toRead = slips.filter((s) => !opts.skip?.has(s.sheet));
  const done: BenchProgress = { rows: [], failures: [], calls: 0, stopped: null };

  let timeouts = 0; // consecutive Nano timeouts
  const watched: ModelClient = {
    initDeviceModel: (onProgress) => client.initDeviceModel(onProgress),
    async generate(call) {
      if (call.route !== 'on_device') return client.generate(call);
      if (timeouts >= limit) throw new Error(`not sent: ${timeouts} consecutive Gemini Nano timeouts`);
      try {
        const response = await client.generate(call);
        timeouts = 0;
        return response;
      } catch (e) {
        timeouts = isDeviceTimeout(e instanceof Error ? e.message : String(e)) ? timeouts + 1 : 0;
        throw e;
      }
    },
  };
  // What was done before the slip where the current streak of timeouts began: a cut goes back to that.
  let beforeStreak = { rows: 0, failures: 0, calls: 0 };

  for (const [i, slip] of toRead.entries()) {
    const where = `slip ${i + 1}/${toRead.length} (${slip.sheet}, slip ${slip.index})`;
    if (i > 0 && opts.pauseS > 0) {
      opts.onProgress?.(`Pause of ${opts.pauseS} s before ${where}…`);
      await sleep(opts.pauseS * 1000);
    }
    if (timeouts === 0) beforeStreak = { rows: done.rows.length, failures: done.failures.length, calls: done.calls };
    const withContext = (f: ReaderFailure): BenchFailure => ({
      sheet: slip.sheet,
      slip: slip.index,
      slipBoxIds: slip.boxes.map((b) => b.id),
      ...(f.box === undefined ? {} : { boxId: slip.boxes[slip.toRead.boxes.findIndex((b) => b.n === f.box)]?.id }),
      ...f,
    });

    opts.onProgress?.(`Reading ${where}…`);
    const read = await readSlip(watched, opts.recipe, slip.toRead, opts.models);
    if (timeouts >= limit) {
      return {
        rows: done.rows.slice(0, beforeStreak.rows),
        failures: done.failures.slice(0, beforeStreak.failures),
        calls: beforeStreak.calls,
        stopped: 'device_timeouts',
      };
    }
    done.calls += opts.recipe === 'local' ? slip.boxes.length + 1 : 2;
    done.failures.push(...read.failures.map(withContext));

    for (const [k, box] of slip.boxes.entries()) {
      const readings = [...(read.byBox.get(slip.toRead.boxes[k].n) ?? [])];
      const ctx = { cropFlagged: slip.cropFlags[k] === true, retriesExhausted: false };
      let state = resolveBox(box.type, readings, policy, ctx);
      if (opts.arbiter && state.status === 'disputed') {
        if (opts.pauseS > 0) {
          opts.onProgress?.(`Pause of ${opts.pauseS} s before the tiebreak of ${slip.sheet} ${box.id}…`);
          await sleep(opts.pauseS * 1000);
        }
        opts.onProgress?.(`Tiebreak of ${slip.sheet} ${box.id}…`);
        const verdict = await arbitrateBox(client, slip.toRead.boxes[k], slip.toRead.language, opts.models.arbiter);
        done.calls++;
        if (verdict.ok) {
          readings.push(verdict.reading);
          state = resolveBox(box.type, readings, { arbiterAutoAccept: true }, ctx);
        } else {
          done.failures.push(withContext(verdict.failure));
        }
      }
      done.rows.push({ sheet: slip.sheet, boxId: box.id, type: box.type, expected: box.expected, readings, state });
    }
    opts.onSlipDone?.({ rows: [...done.rows], failures: [...done.failures], calls: done.calls, stopped: null });
  }
  return done;
}
