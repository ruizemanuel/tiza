import { ON_DEVICE_MODEL, READER_ROLES, TEACHER_MODEL, type InferenceSource, type ReaderRole, type Reading, type ReadingKind } from './types';

/** Lo que admite cada rol. `model` null: un modelo de nube, un id simple (CLOUD_MODEL) salvo los otros dos. */
const ROLE_RULES: Record<ReaderRole, { kind: ReadingKind; sources: readonly InferenceSource[]; model: string | null }> = {
  'nano:per_box': { kind: 'per_box', sources: ['ON_DEVICE', 'RECORDED'], model: ON_DEVICE_MODEL },
  'nano:boxes_view': { kind: 'boxes_view', sources: ['ON_DEVICE', 'RECORDED'], model: ON_DEVICE_MODEL },
  'cloud:boxes_view': { kind: 'boxes_view', sources: ['IN_CLOUD', 'RECORDED'], model: null },
  'cloud:boxes_view_reversed': { kind: 'boxes_view', sources: ['IN_CLOUD', 'RECORDED'], model: null },
  'cloud:arbiter': { kind: 'arbiter', sources: ['IN_CLOUD', 'RECORDED'], model: null },
  teacher: { kind: 'teacher', sources: ['TEACHER'], model: TEACHER_MODEL },
};

function isRole(value: unknown): value is ReaderRole {
  return (READER_ROLES as readonly unknown[]).includes(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Un id de modelo de nube tal cual: minúsculas, dígitos, `.`, `_` y `-`, empezando por letra o dígito. Sin espacios
 * ni mayúsculas, así `allowed()` no cuenta `"gemini-3.5-flash-lite "` como otro modelo.
 */
const CLOUD_MODEL = /^[a-z0-9][a-z0-9._-]*$/;

function isCloudModel(model: string): boolean {
  return CLOUD_MODEL.test(model) && model !== ON_DEVICE_MODEL && model !== TEACHER_MODEL;
}

/**
 * Una lectura que llega de afuera (Firestore, otro cliente), o null si no cumple el contrato: un rol conocido con su
 * `kind`, una fuente y un modelo que el rol admite (en la nube, un id simple), `raw` de texto, `at` finito, `ms`
 * finito y no negativo, y la marca solo `'illegible'`. Así una lectura de nube etiquetada `gemini-nano` no puede
 * formar un par permitido. Devuelve un objeto nuevo con solo los campos de Reading.
 */
export function parseReading(json: unknown): Reading | null {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const { readerId, kind, source, model, raw, mark, ms, at } = json as Record<string, unknown>;
  if (!isRole(readerId)) return null;
  const rule = ROLE_RULES[readerId];
  if (kind !== rule.kind || !rule.sources.includes(source as InferenceSource)) return null;
  if (typeof model !== 'string' || !(rule.model === null ? isCloudModel(model) : model === rule.model)) return null;
  if (typeof raw !== 'string') return null;
  if (mark !== undefined && mark !== 'illegible') return null;
  if (ms !== undefined && !(isFiniteNumber(ms) && ms >= 0)) return null;
  if (!isFiniteNumber(at)) return null;

  return {
    readerId,
    kind: rule.kind,
    source: source as InferenceSource,
    model,
    raw,
    ...(mark === undefined ? {} : { mark }),
    ...(ms === undefined ? {} : { ms }),
    at,
  };
}
