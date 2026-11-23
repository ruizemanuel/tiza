import { normalizeAnswer, summarizeRun, type AnswerType, type EquivalenceOptions, type EvalRow, type EvalSummary } from '@tiza/shared';
import type { CloudModels, RecipeId } from '../ai/readSlip';
import type { BenchFailure, BenchProgress } from './runBench';

/**
 * Modelos de nube elegibles para cada lector en los bancos de /lab (/lab/set-a y el modo lote de /lab/slip).
 * `gemini-3.1-flash-lite` se suma el 17 nov: respondió por AI Logic cuando `gemini-3.8-flash` y `gemini-4-hydrogen` no.
 * El par del producto (20 nov; vistas intercambiadas el 21 nov) está en CLOUD_MODELS: `gemini-3.1-flash-lite` lee la vista de los casilleros y `gemini-3.5-flash-lite` la vista invertida.
 * `gemini-3.8-flash` y `gemini-4-hydrogen` quedan como extras opcionales.
 */
export const MODEL_CHOICES = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
/** Pausa por defecto entre tiras, en segundos, según la receta. */
export const DEFAULT_PAUSE_S: Record<RecipeId, number> = { local: 0, cloud: 13 };
/** Se mide la transcripción: una fracción equivalente a la esperada no cuenta como acierto (modo lote de /lab/slip). */
export const LAB_EQUIVALENCE: EquivalenceOptions = { acceptEquivalentFractions: false };

/** Los controles de una corrida de banco. */
export interface RunSettingsValue {
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  pauseS: number;
  device: string;
}

/** El JSON de una corrida de banco. Cada página le agrega lo suyo. */
export interface BenchRunRecord {
  set: string;
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  equivalence: EquivalenceOptions;
  device: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null; // el mensaje si la corrida se cortó por una excepción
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

/** AAAA-MM-DD en la hora local. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** AAAA-MM-DD-HHMM en la hora local. */
export function localStamp(d: Date): string {
  return `${localDate(d)}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** `<conjunto>-<receta>[-arbiter]-<fecha local>-<equipo>.json`. */
export function runFileName(r: Pick<BenchRunRecord, 'set' | 'recipe' | 'arbiter' | 'startedAt' | 'device'>): string {
  const device = r.device.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'sin-equipo';
  return `${r.set}-${r.recipe}${r.arbiter ? '-arbiter' : ''}-${localDate(new Date(r.startedAt))}-${device}.json`;
}

/**
 * Una corrida guardada, continuada: suma las filas, las fallas y las llamadas de lo que se leyó después, y vuelve a
 * resumir con su equivalencia. Una hoja que ya estaba en la guardada no se repite: sus filas y fallas nuevas quedan
 * afuera (sus llamadas se suman, porque se hicieron). Lo demás (receta, inicio, equipo y lo que agrega cada página) es
 * de la guardada.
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
 * Lo que hay que bajar antes de que una corrida nueva pise el avance guardado en `key`: el registro guardado, si tiene
 * alguna fila, con el nombre de siempre (runFileName; si no se puede armar, `<key>.json`). null si no hay nada que
 * perder.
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
 * Si una corrida se baja sola al terminar: la que continuó una guardada, y la que se cortó porque Gemini Nano dejó de
 * responder (su avance no queda solo en el navegador).
 */
export function downloadsAtEnd(resumed: boolean, progress: Pick<BenchProgress, 'stopped'>): boolean {
  return resumed || progress.stopped === 'device_timeouts';
}

/** Descarga `text` como un archivo del tipo `type`. Solo navegador. */
export function downloadText(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Descarga `data` como JSON con sangría de 2. Solo navegador. */
export function downloadJson(fileName: string, data: unknown): void {
  downloadText(fileName, JSON.stringify(data, null, 2), 'application/json');
}

export function canonical(type: AnswerType, raw: string): string {
  const n = normalizeAnswer(type, raw);
  return n.kind === 'value' ? n.canonical : n.kind === 'blank' ? '(en blanco)' : '(inválido)';
}

export function percent(part: number, whole: number): string {
  return whole === 0 ? '–' : `${((100 * part) / whole).toFixed(1)}%`;
}
