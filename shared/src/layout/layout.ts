export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }   // milímetros, origen arriba a la izquierda de la tira

export interface SlipLayout {
  id: 'T1';
  page: { w: 210; h: 297 };          // A4 vertical
  slipsPerPage: 3;
  slip: { w: 210; h: 99 };
  qrSize: 18;                        // lado del símbolo, sin zona de silencio
  qrA: Point;
  qrB: Point;
  header: Rect;
  questions: Rect;
  box: { x0: 8; y: 69; w: 32; h: 22; pitch: 34; labelY: 67 };
  maxBoxes: 5;
  cropInset: 1.5;                    // mm hacia adentro del borde del casillero
}

export const LAYOUT_T1: SlipLayout = {
  id: 'T1',
  page: { w: 210, h: 297 },
  slipsPerPage: 3,
  slip: { w: 210, h: 99 },
  qrSize: 18,
  qrA: { x: 8, y: 8 },
  qrB: { x: 184, y: 73 },
  header: { x: 32, y: 8, w: 170, h: 14 },
  questions: { x: 8, y: 30, w: 194, h: 30 },
  box: { x0: 8, y: 69, w: 32, h: 22, pitch: 34, labelY: 67 },
  maxBoxes: 5,
  cropInset: 1.5,
};

export const PX_PER_MM = 10;

const VIEW_MARGIN = 2;   // mm alrededor de los casilleros
const LABEL_ROOM = 4;    // mm sobre labelY, la línea base del rótulo

function checkCount(layout: SlipLayout, boxCount: number): void {
  if (!Number.isInteger(boxCount) || boxCount < 1 || boxCount > layout.maxBoxes) {
    throw new RangeError(`boxCount fuera de 1..${layout.maxBoxes}: ${boxCount}`);
  }
}

export function boxRects(layout: SlipLayout, boxCount: number): Rect[] {
  checkCount(layout, boxCount);
  const { x0, y, w, h, pitch } = layout.box;
  return Array.from({ length: boxCount }, (_, i) => ({ x: x0 + i * pitch, y, w, h }));
}

/** Banda con rótulos y casilleros, sin enunciados ni QR: {x: 6, y: 63, w: 34*boxCount + 2, h: 30}. */
export function boxesViewRect(layout: SlipLayout, boxCount: number): Rect {
  checkCount(layout, boxCount);
  const { x0, y, w, h, pitch, labelY } = layout.box;
  const top = labelY - LABEL_ROOM;
  return {
    x: x0 - VIEW_MARGIN,
    y: top,
    w: (boxCount - 1) * pitch + w + 2 * VIEW_MARGIN,
    h: y + h + VIEW_MARGIN - top,
  };
}

/** Esquinas del símbolo en mm, en orden TL, TR, BR, BL. */
export function qrCorners(layout: SlipLayout, corner: 'A' | 'B'): Point[] {
  const { x, y } = corner === 'A' ? layout.qrA : layout.qrB;
  const s = layout.qrSize;
  return [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
}
