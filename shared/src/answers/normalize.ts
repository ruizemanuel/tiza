import type { AnswerType, EquivalenceOptions, Normalized } from './types';

// Caracteres de fracción admitidos: ¼ ½ ¾, U+2150–U+215E y U+2189.
const FRACTION_CHAR = String.raw`[\u00BC-\u00BE\u2150-\u215E\u2189]`;
// Cualquier otro carácter `No` (superíndices, subíndices, dígitos en círculo, U+215F) invalida la
// respuesta: NFKC lo fundiría con los dígitos vecinos (7² → 72).
const COMPATIBILITY_DIGIT = new RegExp(String.raw`(?!${FRACTION_CHAR})\p{No}`, 'u');
// Primer carácter de cada contacto entre un dígito y un carácter de fracción, de cualquier lado.
// Se le agrega un espacio antes de NFKC: 1½ queda 1 1/2 (nunca 11/2) y ½3 queda 1/2 3 (nunca 1/23).
const FRACTION_CHAR_TOUCHING_DIGIT = new RegExp(
  String.raw`\p{Nd}(?=${FRACTION_CHAR})|${FRACTION_CHAR}(?=\p{Nd})`,
  'gu',
);
const WRAPPERS = ['"', "'", '`'];

const INTEGER = /^([+-]?)([0-9]{1,9})$/;
const DECIMAL = /^([+-]?)([0-9]{1,9})(?:\.([0-9]{1,6}))?$/;
const WHOLE_NUMBER = /^[0-9]{1,4}$/;
const FRACTION = /^(?:([0-9]{1,4}) )?([0-9]{1,4})\/([0-9]{1,4})$/;
const CHOICE = /^[A-D]$/;
const WORD = /^[a-zñ]{1,24}$/;
const UNACCENTED: Record<string, string> = { á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u' };

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Limpieza común. Su resultado es también el `raw` de un inválido. */
function cleanCommon(text: string): string {
  let s = collapseSpaces(
    text
      .normalize('NFKC')
      .replace(/[\u2044\u2215]/g, '/') // barra de fracción, barra de división
      .replace(/\u2212/g, '-'), // signo menos
  );
  // Comillas o acentos graves envolventes, capa por capa y sin importar los espacios de afuera.
  while (s.length >= 2 && WRAPPERS.includes(s[0]) && s.endsWith(s[0])) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function stripLeadingZeros(digits: string): string {
  return digits.replace(/^0+(?=[0-9])/, '');
}

/** Sin `+`, y sin `-` cuando la magnitud es cero. */
function withSign(sign: string, magnitude: string): string {
  return sign === '-' && /[1-9]/.test(magnitude) ? `-${magnitude}` : magnitude;
}

function canonicalInteger(s: string): string | null {
  const m = INTEGER.exec(s.replace(/ /g, ''));
  return m ? withSign(m[1], stripLeadingZeros(m[2])) : null;
}

function canonicalDecimal(s: string): string | null {
  const m = DECIMAL.exec(s.replace(/ /g, '').replace(/,/g, '.'));
  if (!m) return null;
  const decimals = (m[3] ?? '').replace(/0+$/, '');
  return withSign(m[1], stripLeadingZeros(m[2]) + (decimals ? `.${decimals}` : ''));
}

function canonicalFraction(s: string): string | null {
  const t = s.replace(/ *\/ */g, '/');
  if (WHOLE_NUMBER.test(t)) return stripLeadingZeros(t);
  const m = FRACTION.exec(t);
  if (!m) return null;
  const denominator = stripLeadingZeros(m[3]);
  if (denominator === '0') return null;
  const proper = `${stripLeadingZeros(m[2])}/${denominator}`;
  return m[1] === undefined ? proper : `${stripLeadingZeros(m[1])} ${proper}`;
}

function canonicalPercent(s: string): string | null {
  return canonicalDecimal(s.replace(/ /g, '').replace(/%$/, ''));
}

function canonicalChoice(s: string): string | null {
  const letter = s.replace(/ /g, '').replace(/[.)]$/, '').toUpperCase();
  return CHOICE.test(letter) ? letter : null;
}

function canonicalWord(s: string): string | null {
  const word = s
    .toLowerCase()
    .replace(/[áéíóúü]/g, (c) => UNACCENTED[c])
    .replace(/\.$/, '');
  return WORD.test(word) ? word : null;
}

const CANONICAL: Record<AnswerType, (cleaned: string) => string | null> = {
  integer: canonicalInteger,
  decimal: canonicalDecimal,
  fraction: canonicalFraction,
  percent: canonicalPercent,
  choice: canonicalChoice,
  word: canonicalWord,
};

export function normalizeAnswer(type: AnswerType, raw: string | null | undefined): Normalized {
  const original = String(raw ?? '');
  if (COMPATIBILITY_DIGIT.test(original)) return { kind: 'invalid', raw: collapseSpaces(original) };
  const spaced = type === 'fraction' ? original.replace(FRACTION_CHAR_TOUCHING_DIGIT, '$& ') : original;
  const cleaned = cleanCommon(spaced);
  if (cleaned === '') return { kind: 'blank' };
  const canonical = CANONICAL[type](cleaned);
  return canonical === null ? { kind: 'invalid', raw: cleaned } : { kind: 'value', canonical };
}

/** true solo si ambos son blank, o ambos value con el mismo canonical. invalid nunca coincide. */
export function sameReading(a: Normalized, b: Normalized): boolean {
  if (a.kind === 'blank') return b.kind === 'blank';
  if (a.kind === 'value') return b.kind === 'value' && a.canonical === b.canonical;
  return false;
}

/** [numerador, denominador] de un canónico de fracción: W N/D = (W·D+N)/D, N = N/1. */
function toRational(canonical: string): [number, number] | null {
  if (WHOLE_NUMBER.test(canonical)) return [Number(canonical), 1];
  const m = FRACTION.exec(canonical);
  const denominator = m ? Number(m[3]) : 0;
  if (!m || denominator === 0) return null;
  return [Number(m[1] ?? '0') * denominator + Number(m[2]), denominator];
}

/** value y key ya son canónicos del mismo tipo. */
export function matchesKey(type: AnswerType, value: string, key: string, opts: EquivalenceOptions): boolean {
  if (value === key) return true;
  if (type !== 'fraction' || !opts.acceptEquivalentFractions) return false;
  const a = toRational(value);
  const b = toRational(key);
  return a !== null && b !== null && a[0] * b[1] === b[0] * a[1];
}
