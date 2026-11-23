import { resolveBox, type AnswerType, type EvalRow } from '@tiza/shared';
import { isDeviceTimeout, type ModelClient } from '../ai/modelClient';
import { arbitrateBox, readSlip, type CloudModels, type ReaderFailure, type RecipeId, type SlipToRead } from '../ai/readSlip';

/**
 * Una tira virtual del banco: sus casilleros con lo esperado, y lo que se manda a leer. `cropFlags`: por casillero, en
 * el mismo orden, si su recorte muestra un borde impreso; resolveBox lo manda a revisión, como en el producto.
 */
export interface BenchSlip {
  sheet: string;
  index: number; // desde 1, dentro de la hoja
  boxes: { id: string; expected: string; type: AnswerType }[]; // en el orden de toRead.boxes
  cropFlags: boolean[];
  toRead: SlipToRead;
}

/** Una falla de lector con su hoja, su tira y, si es de un solo casillero, su identificador. */
export interface BenchFailure extends ReaderFailure {
  sheet: string;
  slip: number;
  slipBoxIds: string[];
  boxId?: string;
}

/** `stopped`: `device_timeouts` si la corrida se cortó porque Gemini Nano dejó de responder; si no, null. */
export interface BenchProgress {
  rows: EvalRow[];
  failures: BenchFailure[];
  calls: number;
  stopped: 'device_timeouts' | null;
}

/**
 * `skip`: hojas que no se leen (las de una corrida guardada que se continúa). `stopAfterDeviceTimeouts`: cuántos plazos
 * vencidos seguidos de Gemini Nano cortan la corrida (por defecto DEVICE_TIMEOUTS_TO_STOP).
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
 * Plazos vencidos seguidos de Gemini Nano que cortan una corrida. Una sesión de Chrome colgada no vuelve a responder
 * hasta recargar la pestaña, y cada llamada espera ON_DEVICE_TIMEOUT_MS (120 s) antes de fallar.
 */
export const DEVICE_TIMEOUTS_TO_STOP = 3;

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Reparte los elementos, en su orden, en `ceil(n / maxSize)` grupos de tamaños lo más parejos posible,
 * los más grandes primero: 21 con 5 da 5-4-4-4-4. Así ninguna tira queda de un solo casillero, cuya vista
 * sería idéntica a su recorte.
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
 * Corre una receta sobre las tiras, salvo las hojas de `skip`, en serie, con un solo cliente. Espera `pauseS` segundos
 * entre una tira y la siguiente, y antes de cada llamada al árbitro; la espera no entra en ningún `ms`. Cada casillero
 * se resuelve con la marca de borde impreso de su recorte (`cropFlags`). Con `arbiter`, desempata con `arbitrateBox`
 * solo los casilleros que quedan `disputed` y vuelve a resolver con `arbiterAutoAccept: true`; sin `arbiter` no hay
 * llamadas al árbitro y la política es `arbiterAutoAccept: false`.
 *
 * Gemini Nano colgado: cuenta los plazos vencidos seguidos de las llamadas a Nano (una respuesta, o cualquier otra
 * falla, vuelve a cero). Al llegar a `stopAfterDeviceTimeouts`, las llamadas a Nano que quedan de esa tira fallan sin
 * mandarse y la corrida termina con `stopped: 'device_timeouts'`, sin las tiras que tuvieron algún plazo vencido de esa
 * racha (aunque ya se hayan avisado con `onSlipDone`): les faltan lecturas por el cuelgue, y al continuar se leen de
 * nuevo.
 */
export async function runBench(client: ModelClient, slips: BenchSlip[], opts: BenchOptions): Promise<BenchProgress> {
  const sleep = opts.sleep ?? wait;
  const policy = { arbiterAutoAccept: opts.arbiter };
  const limit = opts.stopAfterDeviceTimeouts ?? DEVICE_TIMEOUTS_TO_STOP;
  const toRead = slips.filter((s) => !opts.skip?.has(s.sheet));
  const done: BenchProgress = { rows: [], failures: [], calls: 0, stopped: null };

  let timeouts = 0; // plazos vencidos seguidos de Nano
  const watched: ModelClient = {
    initDeviceModel: (onProgress) => client.initDeviceModel(onProgress),
    async generate(call) {
      if (call.route !== 'on_device') return client.generate(call);
      if (timeouts >= limit) throw new Error(`no se mandó: ${timeouts} plazos vencidos seguidos de Gemini Nano`);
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
  // Lo hecho antes de la tira en que empezó la racha de plazos vencidos que va: a eso vuelve un corte.
  let beforeStreak = { rows: 0, failures: 0, calls: 0 };

  for (const [i, slip] of toRead.entries()) {
    const where = `tira ${i + 1}/${toRead.length} (${slip.sheet}, tira ${slip.index})`;
    if (i > 0 && opts.pauseS > 0) {
      opts.onProgress?.(`Pausa de ${opts.pauseS} s antes de la ${where}…`);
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

    opts.onProgress?.(`Leyendo la ${where}…`);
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
          opts.onProgress?.(`Pausa de ${opts.pauseS} s antes del desempate de ${slip.sheet} ${box.id}…`);
          await sleep(opts.pauseS * 1000);
        }
        opts.onProgress?.(`Desempate de ${slip.sheet} ${box.id}…`);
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
