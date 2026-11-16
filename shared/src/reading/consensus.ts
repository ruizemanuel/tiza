import { normalizeAnswer, sameReading } from '../answers/normalize';
import type { AnswerType, Normalized } from '../answers/types';
import type { BoxState, BoxStatus, ConsensusPolicy, Reading } from './types';

type ResolvedBy = BoxState['resolvedBy'];

/** Orden total: `at`, `readerId`, `raw` y, al final, la marca. Cadenas con `<`, nunca con localeCompare. */
function byOrder(a: Reading, b: Reading): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.readerId !== b.readerId) return a.readerId < b.readerId ? -1 : 1;
  if (a.raw !== b.raw) return a.raw < b.raw ? -1 : 1;
  return Number(a.mark === 'illegible') - Number(b.mark === 'illegible'); // sin marca va antes
}

function state(status: BoxStatus, resolvedBy: ResolvedBy, fields: Partial<BoxState> = {}): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates: [], resolvedBy, ...fields };
}

/** Valor o blanco ya acordado (sameReading excluye los inválidos). */
function settled(status: BoxStatus, resolvedBy: ResolvedBy, n: Normalized): BoxState {
  return state(status, resolvedBy, n.kind === 'value' ? { value: n.canonical } : { blank: true });
}

/** La marca manda sobre el texto; un texto inválido se guarda tal cual. */
function reviewed(type: AnswerType, teacher: Reading): BoxState {
  if (teacher.mark === 'illegible') return state('reviewed', 'teacher', { illegible: true });
  const n = normalizeAnswer(type, teacher.raw);
  if (n.kind === 'blank') return state('reviewed', 'teacher', { blank: true });
  return state('reviewed', 'teacher', { value: n.kind === 'value' ? n.canonical : teacher.raw });
}

/** Primera lectura de cada uno de los dos primeros `readerId` distintos. */
function primaries(ordered: Reading[]): Reading[] {
  const firsts: Reading[] = [];
  for (const r of ordered) {
    if (r.kind !== 'per_box' && r.kind !== 'boxes_view') continue;
    if (!firsts.some((f) => f.readerId === r.readerId)) firsts.push(r);
    if (firsts.length === 2) break;
  }
  return firsts;
}

/** Las dos lecturas primarias que compara resolveBox, en su orden. Puede haber menos de dos. */
export function primaryReadings(readings: Reading[]): Reading[] {
  return primaries([...readings].sort(byOrder));
}

/** Canónicos válidos sin repetir, en el orden dado. */
function candidates(readings: Normalized[]): string[] {
  const out: string[] = [];
  for (const n of readings) if (n.kind === 'value' && !out.includes(n.canonical)) out.push(n.canonical);
  return out;
}

export function resolveBox(type: AnswerType, readings: Reading[], policy: ConsensusPolicy): BoxState {
  const ordered = [...readings].sort(byOrder);
  const teacher = ordered.filter((r) => r.kind === 'teacher').at(-1);
  if (teacher) return reviewed(type, teacher);

  const pair = primaries(ordered);
  if (pair.length < 2) return state('pending', null);
  const [first, second] = pair.map((r) => normalizeAnswer(type, r.raw));
  if (sameReading(first, second)) {
    return settled(first.kind === 'blank' ? 'blank' : 'accepted', 'consensus', first);
  }

  const arbiter = ordered.filter((r) => r.kind === 'arbiter').at(-1);
  if (!arbiter) return state('disputed', null, { candidates: candidates([first, second]) });
  const verdict = normalizeAnswer(type, arbiter.raw);
  if (policy.arbiterAutoAccept && (sameReading(verdict, first) || sameReading(verdict, second))) {
    return settled('arbitrated', 'arbiter', verdict);
  }
  return state('needs_review', null, { candidates: candidates([verdict, first, second]) });
}
