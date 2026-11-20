import { describe, expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, boxRects, boxesViewRect, matchSlip, type Mat3, type QrDetection } from '@tiza/shared';
import { cropBorderIntrusion, measureBoxEdges } from '../src/imaging/boxEdges';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { refineFromBoxEdges } from '../src/imaging/refine';
import { rectifyFromDetections, type RectifiedSlip } from '../src/imaging/rectifySlip';
import { photoScaleAt } from '../src/imaging/warp';
import { INK, PX, blankBuffer, drawBoxes, fillRect, tiltedDetections, type Side } from './slipPhoto';

// La tira sintética de boxEdges.test.ts (casilleros con el trazo impreso real, 10 px por mm), con escritura adentro de
// cada casillero para comparar los recortes, y la homografía de matchSlip con el QR A detectado girado, como en las
// fotos de E6 y en las pruebas de la revisión.

const EDGES = ['left', 'right', 'top', 'bottom'] as const;
/** La tira, a 10 px por mm, con MARGIN_MM de fondo alrededor: con el QR A girado 6°, la vista cae cerca del borde. */
const MARGIN_MM = 10;
const TRUTH: Mat3 = [PX, 0, MARGIN_MM * PX, 0, PX, MARGIN_MM * PX, 0, 0, 1];

/**
 * Escritura lejos de los bordes: un trazo vertical corto (no cruza el tramo que promedia measureBoxEdges) y uno
 * horizontal en el medio del alto (fuera de la búsqueda de los bordes superior e inferior).
 */
function drawWriting(buf: PixelBuffer): void {
  for (const b of boxRects(LAYOUT_T1, 5)) {
    const x = b.x + MARGIN_MM;
    const y = b.y + MARGIN_MM;
    fillRect(buf, { x: x + 9, y: y + 7, w: 0.6, h: 8 }, INK);
    fillRect(buf, { x: x + 13, y: y + 10.7, w: 10, h: 0.6 }, INK);
    fillRect(buf, { x: x + 23, y: y + 8, w: 0.5, h: 6 }, INK);
  }
}

function slipPhoto(omit?: (box: number, side: Side) => boolean, skip: number[] = []): PixelBuffer {
  const photo = blankBuffer(LAYOUT_T1.slip.w + 2 * MARGIN_MM, LAYOUT_T1.slip.h + 2 * MARGIN_MM);
  drawBoxes(photo, MARGIN_MM, MARGIN_MM, skip, omit);
  drawWriting(photo);
  return photo;
}

function rectified(photo: PixelBuffer, detections: QrDetection[], refine: boolean): RectifiedSlip {
  const r = rectifyFromDetections(photo, detections, 5, { refine });
  if (!r.ok) throw new Error(`no se enderezó: ${r.reason}`);
  return r.slip;
}

function qrFit(detections: QrDetection[]) {
  const m = matchSlip(LAYOUT_T1, detections);
  if (!m.ok) throw new Error(`matchSlip: ${m.reason}`);
  return m.slip;
}

/**
 * Diferencia absoluta media, en niveles de 0 a 255, entre los recortes de dos tiras enderezadas (RGB), sobre la parte
 * común desde la esquina superior izquierda. Un recorte por casillero mide lo que el casillero medido (ver
 * perBoxCropRect): con la homografía refinada, hasta un píxel más o menos que el del diseño.
 */
function meanAbsDiff(a: PixelBuffer[], b: PixelBuffer[]): number {
  let sum = 0;
  let n = 0;
  a.forEach((crop, k) => {
    const other = b[k];
    expect(Math.abs(crop.width - other.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(crop.height - other.height)).toBeLessThanOrEqual(1);
    for (let y = 0; y < Math.min(crop.height, other.height); y++) {
      for (let x = 0; x < Math.min(crop.width, other.width); x++) {
        const [o, p] = [(y * crop.width + x) * 4, (y * other.width + x) * 4];
        for (let c = 0; c < 3; c++) sum += Math.abs(crop.data[o + c] - other.data[p + c]);
        n += 3;
      }
    }
  });
  return sum / n;
}

const intruded = (crop: PixelBuffer) => EDGES.filter((side) => cropBorderIntrusion(crop)[side]);

/** La foto girada 180°: el píxel (i, j) pasa a (ancho - 1 - i, alto - 1 - j). */
function rotate180(photo: PixelBuffer): PixelBuffer {
  const n = photo.width * photo.height;
  const data = new Uint8ClampedArray(photo.data.length);
  for (let k = 0; k < n; k++) data.set(photo.data.subarray(4 * k, 4 * k + 4), 4 * (n - 1 - k));
  return { width: photo.width, height: photo.height, data };
}

describe('con el QR A detectado girado', () => {
  const photo = slipPhoto();
  const truthCrops = rectified(photo, tiltedDetections(TRUTH, 0), false).boxes;

  it.each([-3, -6])('%d°: en raw los bordes dan unos 3 mm o más y el recorte del casillero 1 tiene un borde', (deg) => {
    const raw = rectified(photo, tiltedDetections(TRUTH, deg), false);
    expect(raw.refinement).toBeNull();
    const edges = measureBoxEdges(photo, raw.slipToImage, 5);
    expect(edges.maxMeasuredAbsMm!).toBeGreaterThan(2.5);
    // El borde derecho del casillero 1 (-3°) o el izquierdo del 2 (-6°) entra por el lado derecho del recorte.
    expect(intruded(raw.boxes[0])).toEqual(['right']);
    expect(meanAbsDiff(raw.boxes, truthCrops)).toBeGreaterThan(4);
  });

  it.each([3, -3, 6, -6])('%d°: refinada, bordes en ±0,3 mm, sin bordes en los recortes y los recortes de la verdad', (deg) => {
    const detections = tiltedDetections(TRUTH, deg);
    const slip = rectified(photo, detections, true);
    expect(slip.refinement).toMatchObject({ refined: true, boxesUsed: [1, 2, 3, 4, 5], vertices: 20, rejected: 0 });
    if (!slip.refinement?.refined) throw new Error('sin refinar');
    expect(slip.slipToImage).toEqual(slip.refinement.slipToImage);
    expect(slip.slipToImage).not.toEqual(qrFit(detections).slipToImage);
    expect(slip.refinement.residualMm).toBeLessThan(0.3);

    const again = measureBoxEdges(photo, slip.slipToImage, 5);
    expect(again.missing).toBe(0);
    expect(again.maxAbsMm!).toBeLessThanOrEqual(0.3);
    slip.boxes.forEach((crop, k) => expect(intruded(crop), `casillero ${k + 1}`).toEqual([]));
    // Cada casillero se recorta por sus bordes, y ninguno va a revisión.
    expect(slip.boxFit).toEqual(Array(5).fill('box'));
    expect(slip.cropFlags).toEqual(Array(5).fill(false));
    // Unas 10 veces menos que la de los recortes por QR (de 4,9 a 7,6 niveles en estas pruebas).
    const mad = meanAbsDiff(slip.boxes, truthCrops);
    expect(mad).toBeLessThan(1);
    expect(mad).toBeLessThan(meanAbsDiff(rectified(photo, detections, false).boxes, truthCrops) / 5);
  });

  it('refineFromBoxEdges da la misma homografía que rectifyFromDetections con refine', () => {
    const detections = tiltedDetections(TRUTH, -3);
    const qr = qrFit(detections);
    const r = refineFromBoxEdges(photo, qr.slipToImage, 5, qr.correspondences);
    expect(r.refined && r.slipToImage).toEqual(rectified(photo, detections, true).slipToImage);
  });

  it('por defecto, rectifyFromDetections refina', () => {
    const detections = tiltedDetections(TRUTH, -3);
    const r = rectifyFromDetections(photo, detections, 5);
    expect(r.ok && r.slip.refinement?.refined).toBe(true);
    expect(r).toEqual(rectifyFromDetections(photo, detections, 5, { refine: true }));
  });

  it.each([-3, 6])('%d°, con la foto al revés: refina igual y da los mismos recortes y la misma vista', (deg) => {
    // TRUTH seguida del giro de 180° de la foto.
    const truthUpsideDown: Mat3 = [-PX, 0, photo.width - MARGIN_MM * PX, 0, -PX, photo.height - MARGIN_MM * PX, 0, 0, 1];
    const upright = rectified(photo, tiltedDetections(TRUTH, deg), true);
    const upsideDown = rectified(rotate180(photo), tiltedDetections(truthUpsideDown, deg), true);
    expect(upsideDown.refinement).toMatchObject({ refined: true, vertices: 20 });
    expect(upsideDown.boxes).toEqual(upright.boxes);
    expect(upsideDown.boxesView).toEqual(upright.boxesView);
  });
});

describe('out_of_frame, too_small y la escala usan la homografía de la que salen los recortes', () => {
  const view = boxesViewRect(LAYOUT_T1, 5);
  /** La x en la foto, en píxeles, del lado izquierdo de la vista de casilleros: la menor de sus dos esquinas. */
  const viewLeftPx = (h: Mat3) =>
    Math.min(applyHomography(h, { x: view.x, y: view.y }).x, applyHomography(h, { x: view.x, y: view.y + view.h }).x);
  /** La tira con el borde izquierdo de la foto `leftMm` mm antes que el de la tira; negativo, la foto corta la tira. */
  function framed(leftMm: number) {
    const photo = blankBuffer(LAYOUT_T1.slip.w + leftMm + MARGIN_MM, LAYOUT_T1.slip.h + 2 * MARGIN_MM);
    drawBoxes(photo, leftMm, MARGIN_MM);
    const truth: Mat3 = [PX, 0, leftMm * PX, 0, PX, MARGIN_MM * PX, 0, 0, 1];
    return { photo, truth };
  }

  it('6°, la foto empieza 1 mm antes que la tira: la de los QR saca la vista de la foto, la refinada no; se endereza', () => {
    const { photo, truth } = framed(1);
    const detections = tiltedDetections(truth, 6);
    expect(viewLeftPx(qrFit(detections).slipToImage)).toBeLessThan(0);
    expect(rectifyFromDetections(photo, detections, 5, { refine: false })).toEqual({ ok: false, reason: 'out_of_frame' });
    const slip = rectified(photo, detections, true);
    expect(slip.refinement?.refined).toBe(true);
    expect(viewLeftPx(slip.slipToImage)).toBeGreaterThan(0);
  });

  it('-6°, la foto corta 6,5 mm de la tira: la de los QR deja la vista adentro, la refinada no; out_of_frame', () => {
    const { photo, truth } = framed(-6.5);
    const detections = tiltedDetections(truth, -6);
    const qr = qrFit(detections);
    expect(viewLeftPx(qr.slipToImage)).toBeGreaterThan(0);
    expect(rectifyFromDetections(photo, detections, 5, { refine: false }).ok).toBe(true);
    const refinement = refineFromBoxEdges(photo, qr.slipToImage, 5, qr.correspondences);
    if (!refinement.refined) throw new Error('sin refinar');
    expect(viewLeftPx(refinement.slipToImage)).toBeLessThan(0);
    expect(rectifyFromDetections(photo, detections, 5)).toEqual({ ok: false, reason: 'out_of_frame' });
  });

  it('la escala informada, la que mira too_small, es la de la homografía refinada', () => {
    const detections = tiltedDetections(TRUTH, -6);
    const slip = rectified(slipPhoto(), detections, true);
    expect(slip.refinement?.refined).toBe(true);
    expect(slip.scalePxPerMm).toBe(photoScaleAt(slip.slipToImage, view));
    // La verdad es 10 px por mm: la de los QR da unos 9,64 y la refinada unos 9,98.
    expect(slip.scalePxPerMm).not.toBeCloseTo(photoScaleAt(qrFit(detections).slipToImage, view), 1);
  });
});

describe('si no hay vértices suficientes, no refina y deja la homografía de los QR', () => {
  /**
   * El refinado no se hace, con su motivo, y los recortes salen de la homografía de matchSlip: por sus bordes los
   * casilleros que dice `boxFit`, y los demás, iguales a los de `{ refine: false }`. Todos van a revisión.
   */
  function expectNotRefined(photo: PixelBuffer, reason: string, vertices: number, boxesUsed: number[], boxFit: string[]) {
    const detections = tiltedDetections(TRUTH, -3);
    const qr = qrFit(detections);
    const direct = refineFromBoxEdges(photo, qr.slipToImage, 5, qr.correspondences);
    expect(direct).toEqual({ refined: false, reason, pass: 1, vertices, boxesUsed });
    const slip = rectified(photo, detections, true);
    expect(slip.refinement).toEqual(direct);
    expect(slip.slipToImage).toEqual(qr.slipToImage);
    expect(slip.boxFit).toEqual(boxFit);
    const raw = rectified(photo, detections, false).boxes;
    slip.boxes.forEach((crop, k) => {
      if (boxFit[k] === 'slip') expect(crop, `casillero ${k + 1}`).toEqual(raw[k]);
      else expect(crop, `casillero ${k + 1}`).not.toEqual(raw[k]);
    });
    expect(slip.cropFlags).toEqual(Array(5).fill(true));
  }

  it('6 vértices (solo el superior de los casilleros 1, 3 y 5, sin inferiores): menos de 8', () => {
    const photo = slipPhoto((k, side) => side === 'bottom' || (side === 'top' && k % 2 === 1));
    // Ningún casillero tiene sus cuatro bordes.
    expectNotRefined(photo, 'too_few_vertices', 6, [1, 3, 5], Array(5).fill('slip'));
  });

  // Los bordes verticales van en todos los casilleros: con dos huecos solos, measureBoxEdges no confirma la recta.
  const horizontalOnly = (boxes: number[]) => (k: number, side: Side) => (side === 'top' || side === 'bottom') && !boxes.includes(k);
  // Con la homografía del QR A girado -3°, los casilleros 1, 2 y 3 se ven 1,09, 0,85 y 0,63 mm más anchos: más que
  // BOX_SIZE_TOL_MM, no se recortan por sus bordes. El 4 y el 5 (0,40 y 0,19 mm), sí, si tienen los cuatro.

  it('sin vértices en los casilleros 1 y 2 (superior e inferior solo en el 3, el 4 y el 5)', () => {
    expectNotRefined(slipPhoto(horizontalOnly([2, 3, 4])), 'no_first_boxes', 12, [3, 4, 5], ['slip', 'slip', 'slip', 'box', 'box']);
  });

  it('sin vértices en los casilleros 4 y 5 (superior e inferior solo en el 1, el 2 y el 3)', () => {
    expectNotRefined(slipPhoto(horizontalOnly([0, 1, 2])), 'no_last_boxes', 12, [1, 2, 3], Array(5).fill('slip'));
  });

  it('8 vértices en 2 casilleros (superior e inferior solo en el 1 y el 5): menos de 3 casilleros', () => {
    const photo = slipPhoto(horizontalOnly([0, 4]));
    expectNotRefined(photo, 'too_few_boxes', 8, [1, 5], ['slip', 'slip', 'slip', 'slip', 'box']);
  });
});

it('con el izquierdo del casillero 1 y el superior del 3 sin trazo, refina con los 16 vértices que quedan', () => {
  const photo = slipPhoto((k, side) => (k === 0 && side === 'left') || (k === 2 && side === 'top'));
  const detections = tiltedDetections(TRUTH, -3);
  const raw = measureBoxEdges(photo, qrFit(detections).slipToImage, 5);
  expect([raw.boxes[0].left, raw.boxes[2].top]).toEqual([null, null]);
  expect(raw.missing).toBe(2);

  const slip = rectified(photo, detections, true);
  expect(slip.refinement).toMatchObject({ refined: true, vertices: 16, rejected: 0, boxesUsed: [1, 2, 3, 4, 5] });
  const again = measureBoxEdges(photo, slip.slipToImage, 5);
  expect(again.missing).toBe(2);
  expect(again.maxMeasuredAbsMm!).toBeLessThanOrEqual(0.3);
  slip.boxes.forEach((crop, k) => expect(intruded(crop), `casillero ${k + 1}`).toEqual([]));
});

it('escritura pegada al borde izquierdo y al superior del casillero 3 los corre 0,5 mm: rechaza esos vértices', () => {
  const photo = slipPhoto();
  const b = boxRects(LAYOUT_T1, 5)[2];
  const [x, y] = [b.x + MARGIN_MM, b.y + MARGIN_MM];
  fillRect(photo, { x: x + 0.2, y: y + 2, w: 0.6, h: 18 }, INK);
  fillRect(photo, { x: x + 2, y: y + 0.2, w: 26, h: 0.6 }, INK);
  const truthEdges = measureBoxEdges(photo, TRUTH, 5);
  expect(truthEdges.boxes[2].left!).toBeCloseTo(0.5, 1);
  expect(truthEdges.boxes[2].top!).toBeCloseTo(0.5, 1);

  const slip = rectified(photo, tiltedDetections(TRUTH, -3), true);
  if (!slip.refinement?.refined) throw new Error('sin refinar');
  // Los tres vértices con un borde corrido: arriba a la izquierda, arriba a la derecha y abajo a la izquierda.
  expect([slip.refinement.vertices, slip.refinement.rejected]).toEqual([17, 3]);
  const again = measureBoxEdges(photo, slip.slipToImage, 5);
  again.boxes.forEach((box, k) => {
    for (const side of EDGES) {
      if (k === 2 && (side === 'left' || side === 'top')) continue; // la escritura los sigue corriendo
      expect(Math.abs(box[side]!), `casillero ${k + 1} ${side}`).toBeLessThanOrEqual(0.3);
    }
  });
  slip.boxes.forEach((crop, k) => expect(intruded(crop), `casillero ${k + 1}`).toEqual([]));
});
