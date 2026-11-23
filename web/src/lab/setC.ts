import type { ExpectedFile } from './photoBatch';

/**
 * Conjunto C (plan 4, opcional): fotos sintéticas de tiras impresas con cifras sueltas de EMNIST, de miles de escritores
 * de NIST SD19. Las fotos se generan en memoria en /lab/set-c (setCPhoto.ts) y nunca se guardan; los archivos de EMNIST
 * están fuera de git, en `eval/private/C/`, y solo el servidor de desarrollo los sirve, bajo `/__private/`.
 */
export const SET_C_TICKET_ID = 'SETC0001';
export const SET_C_SLIPS = 40;
export const SET_C_BOX_COUNT = 5;
/** Casilleros en blanco del conjunto: el 10 % de los 200. */
export const SET_C_BLANKS = 20;
/** Lado de una muestra de EMNIST, en píxeles. */
export const EMNIST_SIDE = 28;
/** Los dos archivos de `emnist-digits-test` (idx comprimido con gzip), en `eval/private/C/`. */
export const EMNIST_FILES = {
  images: 'emnist-digits-test-images-idx3-ubyte.gz',
  labels: 'emnist-digits-test-labels-idx1-ubyte.gz',
} as const;

/** Un casillero: un entero de 1 a 3 cifras, o en blanco (`expected` vacío). `samples`: la muestra de EMNIST de cada cifra, en orden. */
export interface SetCBox { id: string; n: number; type: 'integer'; expected: string; samples: number[] }
export interface SetCSlip { ticketId: string; seat: number; boxes: SetCBox[] }

/** mulberry32: números pseudoaleatorios en [0, 1) a partir de una semilla de 32 bits (el mismo de scripts/make-set-b.mjs). */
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
 * Las 40 tiras del conjunto C para una semilla y las etiquetas de EMNIST (la de cada muestra, de 0 a 9). Misma semilla y
 * mismas etiquetas, mismas tiras. SET_C_BLANKS casilleros en blanco, elegidos al azar; los demás, en partes iguales de 1,
 * 2 y 3 cifras, sin un 0 adelante si tienen más de una. Cada cifra lleva una muestra al azar entre las de su etiqueta,
 * sin repetir ninguna en el conjunto: lo esperado es el número que forman las etiquetas de sus muestras. Lanza
 * RangeError si una etiqueta no es una cifra o si las muestras de alguna cifra no alcanzan.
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
    if (!Number.isInteger(label) || label < 0 || label > 9) throw new RangeError(`la muestra ${i} tiene la etiqueta ${label}, que no es una cifra`);
    pools[label].push(i);
  }
  /** Una muestra de la cifra, sacada de su lista para no repetirla. */
  const sample = (digit: number): number => {
    const pool = pools[digit];
    if (pool.length === 0) throw new RangeError(`no alcanzan las muestras de EMNIST de la cifra ${digit}`);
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

/** Las tiras como archivo de lo esperado de planRun: cada casillero con el N.º de su tira. */
export function expectedFromSetC(slips: SetCSlip[]): ExpectedFile {
  return {
    ticketId: SET_C_TICKET_ID,
    boxes: slips.flatMap((s) => s.boxes.map((b) => ({ id: b.id, seat: s.seat, n: b.n, expected: b.expected, type: b.type }))),
  };
}

/** El nombre de la foto de una tira: termina en su N.º, como las del conjunto B, así el lote lo compara con el del QR. */
export function setCPhotoName(seat: number): string {
  return `setc-${seat}.jpg`;
}

/** Un archivo idx de bytes sin signo: sus dimensiones y sus datos, fila por fila. */
export interface Idx { dims: number[]; data: Uint8Array }

/**
 * Lee un archivo idx (el formato de MNIST y EMNIST): dos bytes en cero, el tipo de dato (solo 0x08, byte sin signo), la
 * cantidad de dimensiones, cada dimensión en 32 bits big-endian, y los datos. Lanza si no es un idx, si el tipo es otro
 * o si los bytes no son exactamente los que dicen las dimensiones.
 */
export function parseIdx(bytes: Uint8Array): Idx {
  if (bytes.length < 4 || bytes[0] !== 0 || bytes[1] !== 0) throw new Error('no es un archivo idx: no empieza con dos ceros');
  if (bytes[2] !== 0x08) throw new Error(`el tipo de dato 0x${bytes[2].toString(16)} no es 0x08 (byte sin signo)`);
  const ndim = bytes[3];
  const header = 4 + 4 * ndim;
  if (ndim === 0 || bytes.length < header) throw new Error(`el encabezado idx de ${ndim} dimensiones está incompleto`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dims = Array.from({ length: ndim }, (_, k) => view.getUint32(4 + 4 * k));
  const count = dims.reduce((a, b) => a * b, 1);
  if (bytes.length - header !== count) throw new Error(`las dimensiones ${dims.join(' x ')} piden ${count} bytes y hay ${bytes.length - header}`);
  return { dims, data: bytes.subarray(header) };
}

/** Las muestras de EMNIST. `labels`: la cifra de cada una. */
export interface DigitSource {
  labels: Uint8Array;
  /** La muestra `i`, derecha: EMNIST_SIDE x EMNIST_SIDE bytes fila por fila desde arriba, 0 = papel y 255 = tinta plena. */
  image(i: number): Uint8Array;
}

/**
 * Las muestras de un par de archivos idx: imágenes de n x 28 x 28 y n etiquetas de 0 a 9. EMNIST guarda cada imagen
 * traspuesta respecto de MNIST: `image` la traspone para que quede derecha. La tinta queda en valores altos, como viene.
 * Lanza si las dimensiones no son esas o si una etiqueta no es una cifra.
 */
export function digitSource(images: Idx, labels: Idx): DigitSource {
  const side = EMNIST_SIDE;
  const [n, rows, cols] = images.dims;
  if (images.dims.length !== 3 || rows !== side || cols !== side) {
    throw new Error(`las imágenes tienen dimensiones ${images.dims.join(' x ')}, no n x ${side} x ${side}`);
  }
  if (labels.dims.length !== 1 || labels.dims[0] !== n) throw new Error(`hay ${n} imágenes y ${labels.dims.join(' x ')} etiquetas`);
  const bad = labels.data.findIndex((l) => l > 9);
  if (bad >= 0) throw new Error(`la etiqueta ${labels.data[bad]} de la muestra ${bad} no es una cifra`);
  return {
    labels: labels.data,
    image(i) {
      if (!Number.isInteger(i) || i < 0 || i >= n) throw new RangeError(`no hay muestra ${i}: hay ${n}`);
      const out = new Uint8Array(side * side);
      const base = i * side * side;
      for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) out[r * side + c] = images.data[base + c * side + r];
      return out;
    },
  };
}

/** Descomprime un archivo .gz con DecompressionStream (navegador; también Node). */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
