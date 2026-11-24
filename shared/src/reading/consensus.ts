import { normalizeAnswer, sameReading } from '../answers/normalize';
import type { AnswerType, Normalized } from '../answers/types';
import {
  ON_DEVICE_MODEL,
  type BoxContext,
  type BoxReason,
  type BoxState,
  type BoxStatus,
  type ConsensusPolicy,
  type ReaderRole,
  type Reading,
} from './types';

/** El contexto por defecto. Congelado: ningún llamador puede cambiarlo para todos. */
export const NO_CONTEXT: Readonly<BoxContext> = Object.freeze({ cropFlagged: false, retriesExhausted: false });

type ResolvedBy = BoxState['resolvedBy'];

/** Orden total: `at`, `readerId`, `raw` y, al final, la marca. Cadenas con `<`, nunca con localeCompare. */
function byOrder(a: Reading, b: Reading): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.readerId !== b.readerId) return a.readerId < b.readerId ? -1 : 1;
  if (a.raw !== b.raw) return a.raw < b.raw ? -1 : 1;
  return Number(a.mark === 'illegible') - Number(b.mark === 'illegible'); // sin marca va antes
}

function state(status: BoxStatus, fields: Partial<BoxState> = {}): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates: [], resolvedBy: null, reason: null, ...fields };
}

/** Valor o blanco ya acordado (sameReading excluye los inválidos). */
function settled(status: BoxStatus, resolvedBy: ResolvedBy, n: Normalized): BoxState {
  return state(status, { resolvedBy, ...(n.kind === 'value' ? { value: n.canonical } : { blank: true }) });
}

function review(reason: BoxReason, candidates: string[]): BoxState {
  return state('needs_review', { reason, candidates });
}

/** La marca manda sobre el texto; un texto inválido se guarda tal cual. */
function reviewed(type: AnswerType, teacher: Reading): BoxState {
  if (teacher.mark === 'illegible') return state('reviewed', { resolvedBy: 'teacher', illegible: true });
  const n = normalizeAnswer(type, teacher.raw);
  if (n.kind === 'blank') return state('reviewed', { resolvedBy: 'teacher', blank: true });
  return state('reviewed', { resolvedBy: 'teacher', value: n.kind === 'value' ? n.canonical : teacher.raw });
}

function isPrimary(r: Reading): boolean {
  return r.kind === 'per_box' || r.kind === 'boxes_view';
}

function onDevice(r: Reading): boolean {
  return r.model === ON_DEVICE_MODEL;
}

/** Dos lecturas pueden aceptar un valor si vienen de modelos distintos, o si las dos son de Nano. */
function allowed(a: Reading, b: Reading): boolean {
  return a.model !== b.model || onDevice(a);
}

interface Pair {
  readings: [Reading, Reading]; // en orden total
  sameModel: boolean;
}

/**
 * El par de primarias: una lectura de cada uno de los dos primeros roles distintos. De los pares permitidos gana el
 * que se completa antes en el orden total (su lectura más tardía va antes) y, a igualdad, el de la otra lectura más
 * temprana. Sin ningún par permitido, la primera lectura de cada rol, marcado como mismo modelo. null con menos de
 * dos roles. `ordered` ya está en orden total.
 */
function primaryPair(ordered: Reading[]): Pair | null {
  const roles: ReaderRole[] = [];
  for (const r of ordered) if (isPrimary(r) && !roles.includes(r.readerId)) roles.push(r.readerId);
  if (roles.length < 2) return null;
  const two = ordered.filter((r) => isPrimary(r) && (r.readerId === roles[0] || r.readerId === roles[1]));
  for (let later = 1; later < two.length; later++) {
    for (let earlier = 0; earlier < later; earlier++) {
      const [a, b] = [two[earlier], two[later]];
      if (a.readerId !== b.readerId && allowed(a, b)) return { readings: [a, b], sameModel: false };
    }
  }
  const firstOf = (role: ReaderRole) => two.find((r) => r.readerId === role)!;
  return { readings: [firstOf(roles[0]), firstOf(roles[1])], sameModel: true };
}

/** Las dos lecturas primarias que compara resolveBox, en orden total. Con un solo rol, su primera lectura; sin ninguno, nada. */
export function primaryReadings(readings: readonly Reading[]): Reading[] {
  const ordered = [...readings].sort(byOrder);
  const pair = primaryPair(ordered);
  return pair ? [...pair.readings] : ordered.filter(isPrimary).slice(0, 1);
}

/** Canónicos válidos sin repetir, en el orden dado. */
function candidates(readings: Normalized[]): string[] {
  const out: string[] = [];
  for (const n of readings) if (n.kind === 'value' && !out.includes(n.canonical)) out.push(n.canonical);
  return out;
}

/** Un canónico de fracción N/D, sin parte entera y con N de dos cifras o más (el canónico no lleva ceros a la izquierda). */
const NO_WHOLE_PART = /^([0-9]{2,})\/([0-9]+)$/;

/**
 * Una fracción impropia sin parte entera, como 81/2: N/D con N de dos cifras o más y N ≥ D. Así leyeron los dos
 * modelos de nube, de acuerdo, un número mixto escrito con la fracción pegada al entero ("8 1/2" → "81/2"; conjunto B,
 * 24 nov). Con N de una cifra no hay entero y numerador que se puedan haber pegado.
 */
function improperFraction(type: AnswerType, n: Normalized): boolean {
  if (type !== 'fraction' || n.kind !== 'value') return false;
  const m = NO_WHOLE_PART.exec(n.canonical);
  return m !== null && Number(m[1]) >= Number(m[2]);
}

/**
 * El estado de un casillero, derivado de sus lecturas en cualquier orden (reglas del 20 nov y del 24 nov, spec §6.4):
 * - el docente manda, aunque haya lecturas de máquina posteriores, con cualquier valor;
 * - con menos de dos roles primarios queda pendiente, o a revisión si se acabaron los reintentos;
 * - dos primarias que coinciden se aceptan, salvo, en este orden, un par del mismo modelo (pendiente, o a revisión sin
 *   reintentos), un `word` con una lectura de Nano, un recorte con borde impreso o una fracción impropia sin parte
 *   entera, como 81/2 (los tres, a revisión);
 * - si no coinciden, disputa; con árbitro, se desempata solo con `arbiterAutoAccept`, si el árbitro coincide con una
 *   primaria de otro modelo, y fuera de un `word` con Nano, de un recorte con borde impreso y de un veredicto que es
 *   una fracción impropia sin parte entera; si no, a revisión (`crop_flagged` con borde impreso; si no,
 *   `improper_fraction` cuando solo eso frenó el desempate; si no, `arbiter_unconfirmed`).
 */
export function resolveBox(
  type: AnswerType,
  readings: readonly Reading[],
  policy: ConsensusPolicy,
  ctx: BoxContext = NO_CONTEXT,
): BoxState {
  const ordered = [...readings].sort(byOrder);
  const teacher = ordered.filter((r) => r.kind === 'teacher').at(-1);
  if (teacher) return reviewed(type, teacher);

  const pair = primaryPair(ordered);
  if (!pair) {
    if (!ctx.retriesExhausted) return state('pending');
    return review('retries_exhausted', candidates(ordered.filter(isPrimary).map((r) => normalizeAnswer(type, r.raw))));
  }

  const [a, b] = pair.readings;
  const [first, second] = [a, b].map((r) => normalizeAnswer(type, r.raw));
  const nanoWord = type === 'word' && (onDevice(a) || onDevice(b));
  if (sameReading(first, second)) {
    const agreed = first.kind === 'value' ? [first.canonical] : [];
    if (pair.sameModel) return ctx.retriesExhausted ? review('same_model', agreed) : state('pending', { reason: 'same_model' });
    if (nanoWord && first.kind === 'value') return review('word_local', agreed);
    if (ctx.cropFlagged) return review('crop_flagged', agreed);
    if (improperFraction(type, first)) return review('improper_fraction', agreed);
    return settled(first.kind === 'blank' ? 'blank' : 'accepted', 'consensus', first);
  }

  // En un `word` con Nano, la lectura de Nano va primera entre las opciones del docente.
  const primaries = nanoWord && !onDevice(a) ? [second, first] : [first, second];
  const arbiter = ordered.filter((r) => r.kind === 'arbiter').at(-1);
  if (!arbiter) return state('disputed', { reason: 'disagree', candidates: candidates(primaries) });
  const verdict = normalizeAnswer(type, arbiter.raw);
  // Coincidir con una primaria de su mismo modelo no es una segunda lectura independiente: no desempata.
  const backs = (n: Normalized, r: Reading) => sameReading(verdict, n) && r.model !== arbiter.model;
  const confirms = backs(first, a) || backs(second, b);
  const tiebreak = policy.arbiterAutoAccept && confirms && !nanoWord;
  const improper = tiebreak && improperFraction(type, verdict);
  if (tiebreak && !ctx.cropFlagged && !improper) return settled('arbitrated', 'arbiter', verdict);
  const reason = ctx.cropFlagged ? 'crop_flagged' : improper ? 'improper_fraction' : 'arbiter_unconfirmed';
  return review(reason, candidates([verdict, ...primaries]));
}
