import { LAYOUT_T1, PX_PER_MM, boxRects, type Mat3, type Rect } from '@tiza/shared';
import type { BoxEdgeOffsets, BoxEdges } from './boxEdges';
import type { PixelBuffer } from './pixelBuffer';
import { warpRegion } from './warp';

/**
 * Cuánto puede diferir, en mm, el ancho o el alto del casillero medido del de LAYOUT_T1 para recortarlo por sus bordes:
 * los casilleros impresos miden lo que dice el diseño, así que una diferencia mayor es un borde mal medido.
 */
export const BOX_SIZE_TOL_MM = 0.6;

/**
 * Cómo salió el recorte de un casillero: `'box'`, por sus cuatro bordes medidos (`perBoxCropRect`); `'slip'`, por el
 * ajuste de la tira, el casillero del diseño achicado `cropInset` con la matriz de la tira.
 */
export type BoxFit = 'box' | 'slip';

/** Un valor en mm redondeado a 0,1 mm: un píxel a PX_PER_MM. */
function snap(mm: number): number {
  return Math.round(mm * PX_PER_MM) / PX_PER_MM;
}

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/**
 * El recorte del casillero `box` (mm de la tira, de LAYOUT_T1) por sus bordes medidos (`offsets`, en la tira enderezada
 * con la matriz con la que se va a recortar): el casillero medido, `x + left`, `w + right − left`, `y + top`,
 * `h + bottom − top`, achicado `insetMm` por lado, con cada valor redondeado a 0,1 mm. null si algún borde quedó sin
 * medir o si el ancho o el alto medidos difieren del diseño en más de BOX_SIZE_TOL_MM.
 */
export function perBoxCropRect(box: Rect, offsets: BoxEdgeOffsets, insetMm: number): Rect | null {
  const { left, right, top, bottom } = offsets;
  if (left === null || right === null || top === null || bottom === null) return null;
  // |w' − w| y |h' − h|, sin pasar por w' y h': 32 + 0,6 − 32 no da 0,6 exacto.
  if (Math.abs(right - left) > BOX_SIZE_TOL_MM || Math.abs(bottom - top) > BOX_SIZE_TOL_MM) return null;
  const measured: Rect = { x: box.x + left, y: box.y + top, w: box.w + right - left, h: box.h + bottom - top };
  const r = inset(measured, insetMm);
  return { x: snap(r.x), y: snap(r.y), w: snap(r.w), h: snap(r.h) };
}

/**
 * Los recortes de los `boxCount` casilleros, a PX_PER_MM, con la matriz `slipToImage`: cada uno por sus bordes medidos
 * con esa matriz (`edges`, de `measureBoxEdges`) si `perBoxCropRect` lo permite (`'box'`), y si no, el casillero del
 * diseño achicado `cropInset` (`'slip'`). Lanza RangeError si `edges` no trae un casillero por cada uno.
 */
export function cropBoxes(
  photo: PixelBuffer,
  slipToImage: Mat3,
  boxCount: number,
  edges: BoxEdges,
): { boxes: PixelBuffer[]; boxFit: BoxFit[] } {
  const rects = boxRects(LAYOUT_T1, boxCount);
  if (edges.boxes.length !== boxCount) {
    throw new RangeError(`cropBoxes: ${edges.boxes.length} casilleros medidos para ${boxCount}`);
  }
  const boxes: PixelBuffer[] = [];
  const boxFit: BoxFit[] = [];
  rects.forEach((b, k) => {
    const own = perBoxCropRect(b, edges.boxes[k], LAYOUT_T1.cropInset);
    boxes.push(warpRegion(photo, slipToImage, own ?? inset(b, LAYOUT_T1.cropInset), PX_PER_MM));
    boxFit.push(own ? 'box' : 'slip');
  });
  return { boxes, boxFit };
}
