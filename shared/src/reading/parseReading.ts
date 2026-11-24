import { ON_DEVICE_MODEL, READER_ROLES, TEACHER_MODEL, type InferenceSource, type ReaderRole, type Reading, type ReadingKind } from './types';

/** What each role accepts. `model` null: a cloud model, a simple id (CLOUD_MODEL) except the other two. */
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
 * A cloud model id as it is: lowercase, digits, `.`, `_` and `-`, starting with a letter or digit. No spaces or
 * capitals, so `allowed()` does not count `"gemini-3.5-flash-lite "` as another model.
 */
const CLOUD_MODEL = /^[a-z0-9][a-z0-9._-]*$/;

function isCloudModel(model: string): boolean {
  return CLOUD_MODEL.test(model) && model !== ON_DEVICE_MODEL && model !== TEACHER_MODEL;
}

/**
 * A reading that arrives from outside (Firestore, another client), or null if it does not meet the contract: a known
 * role with its `kind`, a source and a model that the role admits (in the cloud, a simple id), `raw` as text, finite
 * `at`, finite and non-negative `ms`, and the mark only `'illegible'`. So a cloud reading labelled `gemini-nano`
 * cannot form an allowed pair. Returns a new object with only the fields of Reading.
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
