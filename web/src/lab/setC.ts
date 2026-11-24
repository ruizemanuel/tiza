import type { ExpectedFile } from './photoBatch';

/**
 * Set C (plan 4, optional): synthetic photos of printed slips with single EMNIST digits, from thousands of NIST SD19
 * writers. The photos are generated in memory at /lab/set-c (setCPhoto.ts) and never saved; the EMNIST files are
 * outside git, in `eval/private/C/`, and only the development server serves them, under `/__private/`.
 */
export const SET_C_TICKET_ID = 'SETC0001';
export const SET_C_SLIPS = 40;
export const SET_C_BOX_COUNT = 5;
/** Blank boxes of the set: 10 % of the 200. */
export const SET_C_BLANKS = 20;
/** Side of an EMNIST sample, in pixels. */
export const EMNIST_SIDE = 28;
/** The two files of `emnist-digits-test` (idx compressed with gzip), in `eval/private/C/`. */
export const EMNIST_FILES = {
  images: 'emnist-digits-test-images-idx3-ubyte.gz',
  labels: 'emnist-digits-test-labels-idx1-ubyte.gz',
} as const;

/** A box: an integer of 1 to 3 digits, or blank (`expected` empty). `samples`: the EMNIST sample of each digit, in order. */
export interface SetCBox { id: string; n: number; type: 'integer'; expected: string; samples: number[] }
export interface SetCSlip { ticketId: string; seat: number; boxes: SetCBox[] }

/** mulberry32: pseudorandom numbers in [0, 1) from a 32-bit seed (the same one as scripts/make-set-b.mjs). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The 40 slips of set C for a seed and the EMNIST labels (that of each sample, from 0 to 9). Same seed and same
 * labels, same slips. SET_C_BLANKS boxes are blank, chosen at random; the others, in equal parts of 1, 2 and 3 digits,
 * without a leading 0 if they have more than one. Each digit gets a random sample among those of its label, without
 * repeating any in the set: what is expected is the number that the labels of its samples form. Throws RangeError if a
 * label is not a digit or if the samples of some digit are not enough.
 */
export function planSetC(seed: number, labels: ArrayLike<number>): SetCSlip[] {
  const rng = seededRandom(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
  const shuffle = <T>(xs: T[]): T[] => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = int(0, i);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const pools: number[][] = Array.from({ length: 10 }, () => []);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    if (!Number.isInteger(label) || label < 0 || label > 9) throw new RangeError(`sample ${i} has label ${label}, which is not a digit`);
    pools[label].push(i);
  }
  /** A sample of the digit, taken out of its list so it is not repeated. */
  const sample = (digit: number): number => {
    const pool = pools[digit];
    if (pool.length === 0) throw new RangeError(`there are not enough EMNIST samples of digit ${digit}`);
    const k = int(0, pool.length - 1);
    const chosen = pool[k];
    pool[k] = pool[pool.length - 1];
    pool.pop();
    return chosen;
  };

  const total = SET_C_SLIPS * SET_C_BOX_COUNT;
  const blanks = new Set(shuffle(Array.from({ length: total }, (_, k) => k)).slice(0, SET_C_BLANKS));
  const digitCounts = shuffle(Array.from({ length: total - SET_C_BLANKS }, (_, k) => 1 + (k % 3)));
  let written = 0;
  return Array.from({ length: SET_C_SLIPS }, (_, s) => ({
    ticketId: SET_C_TICKET_ID,
    seat: s + 1,
    boxes: Array.from({ length: SET_C_BOX_COUNT }, (_, k): SetCBox => {
      const id = `N${s + 1}-C${k + 1}`;
      if (blanks.has(s * SET_C_BOX_COUNT + k)) return { id, n: k + 1, type: 'integer', expected: '', samples: [] };
      const count = digitCounts[written++];
      const digits = Array.from({ length: count }, (_, d) => int(d === 0 && count > 1 ? 1 : 0, 9));
      return { id, n: k + 1, type: 'integer', expected: digits.join(''), samples: digits.map(sample) };
    }),
  }));
}

/** The slips as the file of what is expected for planRun: each box with the seat of its slip. */
export function expectedFromSetC(slips: SetCSlip[]): ExpectedFile {
  return {
    ticketId: SET_C_TICKET_ID,
    boxes: slips.flatMap((s) => s.boxes.map((b) => ({ id: b.id, seat: s.seat, n: b.n, expected: b.expected, type: b.type }))),
  };
}

/** The name of a slip's photo: it ends in its seat, like those of set B, so the batch compares it with the one in the QR. */
export function setCPhotoName(seat: number): string {
  return `setc-${seat}.jpg`;
}

/** An idx file of unsigned bytes: its dimensions and its data, row by row. */
export interface Idx { dims: number[]; data: Uint8Array }

/**
 * Reads an idx file (the MNIST and EMNIST format): two zero bytes, the data type (only 0x08, unsigned byte), the
 * number of dimensions, each dimension as 32-bit big-endian, and the data. Throws if it is not an idx, if the type is
 * another one or if the bytes are not exactly what the dimensions say.
 */
export function parseIdx(bytes: Uint8Array): Idx {
  if (bytes.length < 4 || bytes[0] !== 0 || bytes[1] !== 0) throw new Error('not an idx file: it does not start with two zeros');
  if (bytes[2] !== 0x08) throw new Error(`the data type 0x${bytes[2].toString(16)} is not 0x08 (unsigned byte)`);
  const ndim = bytes[3];
  const header = 4 + 4 * ndim;
  if (ndim === 0 || bytes.length < header) throw new Error(`the idx header of ${ndim} dimensions is incomplete`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dims = Array.from({ length: ndim }, (_, k) => view.getUint32(4 + 4 * k));
  const count = dims.reduce((a, b) => a * b, 1);
  if (bytes.length - header !== count) throw new Error(`the dimensions ${dims.join(' x ')} need ${count} bytes and there are ${bytes.length - header}`);
  return { dims, data: bytes.subarray(header) };
}

/** The EMNIST samples. `labels`: the digit of each one. */
export interface DigitSource {
  labels: Uint8Array;
  /** Sample `i`, upright: EMNIST_SIDE x EMNIST_SIDE bytes row by row from the top, 0 = paper and 255 = full ink. */
  image(i: number): Uint8Array;
}

/**
 * The samples of a pair of idx files: images of n x 28 x 28 and n labels from 0 to 9. EMNIST stores each image
 * transposed relative to MNIST: `image` transposes it so that it ends up upright. The ink stays at high values, as it
 * comes. Throws if the dimensions are not those or if a label is not a digit.
 */
export function digitSource(images: Idx, labels: Idx): DigitSource {
  const side = EMNIST_SIDE;
  const [n, rows, cols] = images.dims;
  if (images.dims.length !== 3 || rows !== side || cols !== side) {
    throw new Error(`the images have dimensions ${images.dims.join(' x ')}, not n x ${side} x ${side}`);
  }
  if (labels.dims.length !== 1 || labels.dims[0] !== n) throw new Error(`there are ${n} images and ${labels.dims.join(' x ')} labels`);
  const bad = labels.data.findIndex((l) => l > 9);
  if (bad >= 0) throw new Error(`label ${labels.data[bad]} of sample ${bad} is not a digit`);
  return {
    labels: labels.data,
    image(i) {
      if (!Number.isInteger(i) || i < 0 || i >= n) throw new RangeError(`there is no sample ${i}: there are ${n}`);
      const out = new Uint8Array(side * side);
      const base = i * side * side;
      for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) out[r * side + c] = images.data[base + c * side + r];
      return out;
    },
  };
}

/** Decompresses a .gz file with DecompressionStream (browser; also Node). */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
