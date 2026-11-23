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

/** Una corrida que se guarda tira a tira. `stopped`: device_timeouts si se cortó porque Gemini Nano dejó de responder. */
export interface SavedRunRecord extends BenchRunRecord { stopped: BenchProgress['stopped'] }

/** Dónde se guarda el avance de una corrida en este navegador. */
export function progressKey(set: string, recipe: string): string {
  return `tiza.lab.bench.${set}.${recipe}`;
}

/** Guarda el avance de la corrida; false si el navegador no deja (sin espacio, o el almacenamiento bloqueado). */
export function saveProgress(record: SavedRunRecord): boolean {
  try {
    localStorage.setItem(progressKey(record.set, record.recipe), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** El avance guardado de una corrida, o null si no hay o no se puede leer. */
export function loadProgress(set: string, recipe: RecipeId): unknown {
  try {
    const text = localStorage.getItem(progressKey(set, recipe));
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Corre `slips` con la receta, el desempate, los modelos y la pausa de `start`, salteando las hojas que `start` ya
 * tiene, y devuelve el registro final. `start` es la corrida guardada que se continúa (`resumed`) o una nueva sin filas.
 * Al empezar, después de cada tira y al terminar, el registro (start más lo leído, con resumeRecord) se guarda en
 * localStorage (progressKey) y se avisa con `onRecord`, junto con si se pudo guardar. Una corrida nueva baja antes el
 * avance guardado que va a pisar, si tiene filas. Una excepción queda en el registro (`error`), con las tiras
 * completas. Al terminar se baja sola la corrida continuada y la cortada porque Gemini Nano dejó de responder
 * (downloadsAtEnd). Lo usan el modo lote de /lab/slip y /lab/set-c.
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
  // Lo último que terminó: si la corrida se corta, el registro guarda las tiras completas y el error.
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
