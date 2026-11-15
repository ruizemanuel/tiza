import type { Point } from './layout';

export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Gauss con pivoteo parcial y sustitución hacia atrás. Modifica `a` y `b`. */
function gauss(a: number[][], b: number[]): number[] {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    [a[c], a[p]] = [a[p], a[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = a[r][c] / a[c][c];
      for (let k = c; k < n; k++) a[r][k] -= f * a[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= a[r][k] * x[k];
    x[r] = s / a[r][r];
  }
  return x;
}

/**
 * Mínimos cuadrados con h[8] = 1: dos filas por par y ecuaciones normales (AᵀA h = Aᵀb),
 * resueltas con Gauss. Coordenadas crudas, sin normalizar.
 */
export function solveHomography(pairs: { from: Point; to: Point }[]): Mat3 {
  if (pairs.length < 4) throw new RangeError(`hacen falta al menos 4 pares: ${pairs.length}`);
  const ata = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const atb = new Array<number>(8).fill(0);
  for (const { from: { x, y }, to: { x: u, y: v } } of pairs) {
    const rows: [number[], number][] = [
      [[x, y, 1, 0, 0, 0, -u * x, -u * y], u],
      [[0, 0, 0, x, y, 1, -v * x, -v * y], v],
    ];
    for (const [row, rhs] of rows) {
      for (let i = 0; i < 8; i++) {
        atb[i] += row[i] * rhs;
        for (let j = 0; j < 8; j++) ata[i][j] += row[i] * row[j];
      }
    }
  }
  const h = gauss(ata, atb);
  if (!h.every(Number.isFinite)) throw new Error('puntos degenerados: la homografía no tiene solución');
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyHomography(h: Mat3, p: Point): Point {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  return { x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w };
}
