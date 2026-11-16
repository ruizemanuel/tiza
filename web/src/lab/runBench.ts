import { resolveBox, type AnswerType, type EvalRow } from '@tiza/shared';
import type { ModelClient } from '../ai/modelClient';
import { arbitrateBox, readSlip, type CloudModels, type ReaderFailure, type RecipeId, type SlipToRead } from '../ai/readSlip';

/** Una tira virtual del banco: sus casilleros con lo esperado, y lo que se manda a leer. */
export interface BenchSlip {
  sheet: string;
  index: number; // desde 1, dentro de la hoja
  boxes: { id: string; expected: string; type: AnswerType }[]; // en el orden de toRead.boxes
  toRead: SlipToRead;
}

/** Una falla de lector con su hoja, su tira y, si es de un solo casillero, su identificador. */
export interface BenchFailure extends ReaderFailure {
  sheet: string;
  slip: number;
  slipBoxIds: string[];
  boxId?: string;
}

export interface BenchProgress {
  rows: EvalRow[];
  failures: BenchFailure[];
  calls: number;
}

export interface BenchOptions {
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  pauseS: number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (text: string) => void;
  onSlipDone?: (progress: BenchProgress) => void;
}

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
 * Corre una receta sobre las tiras, en serie, con un solo cliente. Espera `pauseS` segundos entre una tira
 * y la siguiente, y antes de cada llamada al árbitro; la espera no entra en ningún `ms`. Con `arbiter`,
 * desempata con `arbitrateBox` solo los casilleros que quedan `disputed` y vuelve a resolver con
 * `arbiterAutoAccept: true`; sin `arbiter` no hay llamadas al árbitro y la política es `arbiterAutoAccept: false`.
 */
export async function runBench(client: ModelClient, slips: BenchSlip[], opts: BenchOptions): Promise<BenchProgress> {
  const sleep = opts.sleep ?? wait;
  const policy = { arbiterAutoAccept: opts.arbiter };
  const done: BenchProgress = { rows: [], failures: [], calls: 0 };

  for (const [i, slip] of slips.entries()) {
    const where = `tira ${i + 1}/${slips.length} (${slip.sheet}, tira ${slip.index})`;
    if (i > 0 && opts.pauseS > 0) {
      opts.onProgress?.(`Pausa de ${opts.pauseS} s antes de la ${where}…`);
      await sleep(opts.pauseS * 1000);
    }
    const withContext = (f: ReaderFailure): BenchFailure => ({
      sheet: slip.sheet,
      slip: slip.index,
      slipBoxIds: slip.boxes.map((b) => b.id),
      ...(f.box === undefined ? {} : { boxId: slip.boxes[slip.toRead.boxes.findIndex((b) => b.n === f.box)]?.id }),
      ...f,
    });

    opts.onProgress?.(`Leyendo la ${where}…`);
    const read = await readSlip(client, opts.recipe, slip.toRead, Date.now, opts.models);
    done.calls += opts.recipe === 'local' ? slip.boxes.length + 1 : 2;
    done.failures.push(...read.failures.map(withContext));

    for (const [k, box] of slip.boxes.entries()) {
      const readings = [...(read.byBox.get(slip.toRead.boxes[k].n) ?? [])];
      let state = resolveBox(box.type, readings, policy);
      if (opts.arbiter && state.status === 'disputed') {
        if (opts.pauseS > 0) {
          opts.onProgress?.(`Pausa de ${opts.pauseS} s antes del desempate de ${slip.sheet} ${box.id}…`);
          await sleep(opts.pauseS * 1000);
        }
        opts.onProgress?.(`Desempate de ${slip.sheet} ${box.id}…`);
        const verdict = await arbitrateBox(client, slip.toRead.boxes[k], slip.toRead.language, Date.now, opts.models);
        done.calls++;
        if (verdict.ok) {
          readings.push(verdict.reading);
          state = resolveBox(box.type, readings, { arbiterAutoAccept: true });
        } else {
          done.failures.push(withContext(verdict.failure));
        }
      }
      done.rows.push({ sheet: slip.sheet, boxId: box.id, type: box.type, expected: box.expected, readings, state });
    }
    opts.onSlipDone?.({ rows: [...done.rows], failures: [...done.failures], calls: done.calls });
  }
  return done;
}
