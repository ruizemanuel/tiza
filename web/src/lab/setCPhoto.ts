import { LAYOUT_T1, boxRects, renderSlipSvg, solveHomography, type Mat3, type Point, type Rect } from '@tiza/shared';
import { toImageData, toJpegBlob, type PixelBuffer } from '../imaging/pixelBuffer';
import { qrMatrix } from '../imaging/qrMatrix';
import { warpRegion } from '../imaging/warp';
import { EMNIST_SIDE, seededRandom, type DigitSource, type SetCSlip } from './setC';

/** Pixels per mm of the drawn slip and, at its center, of the photo: roughly those of the set B Moto G32 photos. */
export const SET_C_PX_PER_MM = 12;
/** Maximum rotation of the slip in the photo, in degrees: in the plane of the photo and out of it (the perspective), on each axis. */
export const MAX_TILT_DEG = 2;
/** Maximum rotation of each digit in its box, in degrees. */
const MAX_DIGIT_DEG = 7;
/** The ink stays inside the crop the model reads, 1.5 mm or more from its edge: away from the printed border. */
const DIGIT_CLEARANCE_MM = LAYOUT_T1.cropInset + 1.5;
const SOURCE_MARGIN_MM = 12; // table around the drawn slip: the photo never samples outside it
const PHOTO_MARGIN_MM = 6; // table around the slip in the photo
const CAMERA_MM = 300; // distance from the camera to the slip
const INK_GAIN = 1.2; // EMNIST ink reaches 255 at the center of the stroke; this way the stroke becomes opaque a little earlier
const JPEG_QUALITY = 0.85;

type RGB = readonly [number, number, number];
const INKS: readonly RGB[] = [[28, 28, 34], [30, 44, 120], [72, 72, 80]]; // black pen, blue pen, pencil
const TABLES: readonly RGB[] = [[112, 96, 80], [92, 98, 104], [150, 140, 125]];
const SLIP_CORNERS: readonly Point[] = [
  { x: 0, y: 0 },
  { x: LAYOUT_T1.slip.w, y: 0 },
  { x: LAYOUT_T1.slip.w, y: LAYOUT_T1.slip.h },
  { x: 0, y: LAYOUT_T1.slip.h },
];

/** The rectangle with ink of a sample, in its pixels: [x0, x1) x [y0, y1). */
export interface InkBounds { x0: number; y0: number; x1: number; y1: number }

/** The rectangle of the pixels with some ink of an upright EMNIST sample, or null if it has none. */
export function inkBounds(image: Uint8Array): InkBounds | null {
  let [x0, y0, x1, y1] = [EMNIST_SIDE, EMNIST_SIDE, 0, 0];
  for (let y = 0; y < EMNIST_SIDE; y++) {
    for (let x = 0; x < EMNIST_SIDE; x++) {
      if (image[y * EMNIST_SIDE + x] === 0) continue;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + 1), Math.max(y1, y + 1)];
    }
  }
  return x1 === 0 ? null : { x0, y0, x1, y1 };
}

/** A digit on the slip: the center of its rectangle with ink (in mm), the mm per pixel of the sample and the rotation (in radians). */
export interface Glyph { cx: number; cy: number; mmPerPx: number; angle: number }

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/**
 * Where each digit of a box goes, from left to right, as a person would write them: all of one height (9 to 12.5 mm of
 * ink) with a little scale of their own, rotated up to MAX_DIGIT_DEG, with an even gap between one and the next and the
 * number shifted within the box. If they do not fit, they shrink together: the rectangle with ink of each one, rotated,
 * stays DIGIT_CLEARANCE_MM or more from the printed border.
 */
export function placeDigits(box: Rect, bounds: InkBounds[], rng: () => number): Glyph[] {
  const safe = inset(box, DIGIT_CLEARANCE_MM);
  const between = (lo: number, hi: number) => lo + (hi - lo) * rng();
  const height = between(9, 12.5);
  let gap = between(0.8, 2.2);
  const glyphs = bounds.map((b) => {
    const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
    const mmPerPx = (height * between(0.9, 1.1)) / h;
    const angle = (between(-MAX_DIGIT_DEG, MAX_DIGIT_DEG) * Math.PI) / 180;
    const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
    // The rectangle the rotated ink occupies, in mm.
    return { mmPerPx, angle, w: mmPerPx * (w * cos + h * sin), h: mmPerPx * (w * sin + h * cos) };
  });
  const width = glyphs.reduce((sum, g) => sum + g.w, 0) + gap * (glyphs.length - 1);
  const fit = Math.min(1, safe.w / width, safe.h / Math.max(...glyphs.map((g) => g.h)));
  for (const g of glyphs) [g.mmPerPx, g.w, g.h] = [g.mmPerPx * fit, g.w * fit, g.h * fit];
  gap *= fit;
  let x = safe.x + (safe.w - width * fit) * between(0.1, 0.9);
  const y = safe.y + safe.h / 2 + between(-1, 1);
  return glyphs.map((g) => {
    const cx = x + g.w / 2;
    x += g.w + gap;
    const cy = Math.min(Math.max(y + between(-0.5, 0.5), safe.y + g.h / 2), safe.y + safe.h - g.h / 2);
    return { cx, cy, mmPerPx: g.mmPerPx, angle: g.angle };
  });
}

/**
 * The photo: the slip with PHOTO_MARGIN_MM of table around it, seen by a camera at CAMERA_MM, rotated up to MAX_TILT_DEG
 * in the plane (`roll`) and on each axis out of it (`pitch`, `yaw`), at SET_C_PX_PER_MM at the center of the slip.
 * `corners`: the corners of the slip in the photo (TL, TR, BR, BL); `slipToPhoto`: slip mm → photo pixels.
 */
export function photoGeometry(rng: () => number) {
  const s = SET_C_PX_PER_MM;
  const { w, h } = LAYOUT_T1.slip;
  const width = Math.round((w + 2 * PHOTO_MARGIN_MM) * s);
  const height = Math.round((h + 2 * PHOTO_MARGIN_MM) * s);
  const tilt = () => (rng() * 2 - 1) * MAX_TILT_DEG;
  const degrees = { roll: tilt(), pitch: tilt(), yaw: tilt() };
  const [roll, pitch, yaw] = [degrees.roll, degrees.pitch, degrees.yaw].map((d) => (d * Math.PI) / 180);
  const project = ({ x, y }: Point): Point => {
    const [px, py] = [x - w / 2, y - h / 2];
    const [x1, z1] = [px * Math.cos(yaw), -px * Math.sin(yaw)];
    const [y2, z2] = [py * Math.cos(pitch) - z1 * Math.sin(pitch), py * Math.sin(pitch) + z1 * Math.cos(pitch)];
    const [x3, y3] = [x1 * Math.cos(roll) - y2 * Math.sin(roll), x1 * Math.sin(roll) + y2 * Math.cos(roll)];
    const depth = CAMERA_MM + z2;
    return { x: width / 2 + (s * CAMERA_MM * x3) / depth, y: height / 2 + (s * CAMERA_MM * y3) / depth };
  };
  const corners = SLIP_CORNERS.map(project);
  const slipToPhoto: Mat3 = solveHomography(SLIP_CORNERS.map((from, k) => ({ from, to: corners[k] })));
  return { width, height, degrees, corners, slipToPhoto };
}

function context(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('the browser does not give a 2D context');
  return ctx;
}

function css([r, g, b]: RGB): string {
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
}

/** The printed slip, with the print SVG (QR, header and boxes), drawn at `at`, `at` at `widthPx` x `heightPx`. */
async function drawSlip(ctx: OffscreenCanvasRenderingContext2D, slip: SetCSlip, at: number, widthPx: number, heightPx: number) {
  const svg = renderSlipSvg(LAYOUT_T1, {
    ticketId: slip.ticketId,
    seat: slip.seat,
    // The header texts are part of the synthetic set's data: they stay in Spanish as measured, like the handwriting content.
    title: 'Conjunto C',
    className: 'Sintético: cifras sueltas de EMNIST',
    studentLabel: null,
    questions: slip.boxes.map(() => ''),
    language: 'es',
  }, qrMatrix);
  // At its size in pixels, so that the browser draws it at that resolution and does not enlarge it.
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  doc.documentElement.setAttribute('width', String(widthPx));
  doc.documentElement.setAttribute('height', String(heightPx));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    ctx.drawImage(img, at, at, widthPx, heightPx);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A digit in ink `ink`: the sample as opacity, enlarged and rotated about the center of its ink. */
function drawGlyph(ctx: OffscreenCanvasRenderingContext2D, image: Uint8Array, b: InkBounds, g: Glyph, ink: RGB): void {
  const glyph = new OffscreenCanvas(EMNIST_SIDE, EMNIST_SIDE);
  const pixels = new ImageData(EMNIST_SIDE, EMNIST_SIDE);
  image.forEach((v, p) => pixels.data.set([ink[0], ink[1], ink[2], Math.min(255, v * INK_GAIN)], p * 4));
  context(glyph).putImageData(pixels, 0, 0);
  const s = SET_C_PX_PER_MM;
  ctx.save();
  ctx.translate((g.cx + SOURCE_MARGIN_MM) * s, (g.cy + SOURCE_MARGIN_MM) * s);
  ctx.rotate(g.angle);
  ctx.scale(g.mmPerPx * s, g.mmPerPx * s);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(glyph, -(b.x0 + b.x1) / 2, -(b.y0 + b.y1) / 2);
  ctx.restore();
}

/** Gaussian blur of `sigmaPx` (the canvas `blur` filter), over the table at the edges. */
function blur(buf: PixelBuffer, sigmaPx: number, table: RGB): PixelBuffer {
  const sharp = new OffscreenCanvas(buf.width, buf.height);
  context(sharp).putImageData(toImageData(buf), 0, 0);
  const out = new OffscreenCanvas(buf.width, buf.height);
  const ctx = context(out);
  ctx.fillStyle = css(table);
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.filter = `blur(${sigmaPx.toFixed(2)}px)`;
  ctx.drawImage(sharp, 0, 0);
  return { width: buf.width, height: buf.height, data: ctx.getImageData(0, 0, out.width, out.height).data };
}

/** Sensor noise (2 to 6 levels of deviation) and then a light gradient: the darkest side loses 8 to 30 %. */
function noiseAndLight(buf: PixelBuffer, rng: () => number): void {
  const sigma = 2 + 4 * rng();
  const direction = 2 * Math.PI * rng();
  const [dx, dy] = [Math.cos(direction), Math.sin(direction)];
  const darkest = 0.08 + 0.22 * rng();
  const exposure = 0.94 + 0.06 * rng();
  const along = [0, buf.width].flatMap((x) => [0, buf.height].map((y) => x * dx + y * dy));
  const [lo, span] = [Math.min(...along), Math.max(...along) - Math.min(...along)];
  const d = buf.data;
  for (let y = 0; y < buf.height; y++) {
    for (let x = 0; x < buf.width; x++) {
      const light = exposure * (1 - (darkest * (x * dx + y * dy - lo)) / span);
      // Almost normal, deviation 1: the sum of three uniforms, centered and scaled.
      const noise = 2 * sigma * (rng() + rng() + rng() - 1.5);
      const o = (y * buf.width + x) * 4;
      for (let c = 0; c < 3; c++) d[o + c] = (d[o + c] + noise) * light;
    }
  }
}

/**
 * The photo of a set C slip, in memory. The slip with the print SVG (the QR codes of its ticket and seat, the header
 * and the boxes with their gray border) on paper, on a table, at SET_C_PX_PER_MM; each digit of each box, the EMNIST
 * sample in dark ink (placeDigits); then the perspective (photoGeometry), a blur of 0.5 to 1.3 px, noise, a light
 * gradient and JPEG at 85 %. Same slip, same samples and same seed, same photo in the same browser. Browser only
 * (canvas and DOMParser).
 */
export async function renderSetCPhoto(slip: SetCSlip, digits: DigitSource, seed: number): Promise<Blob> {
  const rng = seededRandom((seed ^ Math.imul(slip.seat, 0x9e3779b1)) >>> 0);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];
  const s = SET_C_PX_PER_MM;
  const m = SOURCE_MARGIN_MM;
  const { w, h } = LAYOUT_T1.slip;
  const canvas = new OffscreenCanvas(Math.round((w + 2 * m) * s), Math.round((h + 2 * m) * s));
  const ctx = context(canvas);
  const table = pick(TABLES);
  const ink = pick(INKS);
  const paper: RGB = [244 + 8 * rng(), 242 + 8 * rng(), 234 + 10 * rng()];
  ctx.fillStyle = css(table);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = css(paper);
  ctx.fillRect(m * s, m * s, w * s, h * s);
  await drawSlip(ctx, slip, m * s, w * s, h * s);

  const rects = boxRects(LAYOUT_T1, slip.boxes.length);
  slip.boxes.forEach((box, k) => {
    if (box.samples.length === 0) return;
    const images = box.samples.map((i) => digits.image(i));
    const bounds = images.map((image, j) => {
      const b = inkBounds(image);
      if (!b) throw new Error(`EMNIST sample ${box.samples[j]} has no ink`);
      return b;
    });
    placeDigits(rects[k], bounds, rng).forEach((g, j) => drawGlyph(ctx, images[j], bounds[j], g, ink));
  });
  const drawn: PixelBuffer = { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };

  const geometry = photoGeometry(rng);
  const photoToDrawn = solveHomography(geometry.corners.map((from, k) => ({
    from,
    to: { x: (SLIP_CORNERS[k].x + m) * s, y: (SLIP_CORNERS[k].y + m) * s },
  })));
  const photo = blur(warpRegion(drawn, photoToDrawn, { x: 0, y: 0, w: geometry.width, h: geometry.height }, 1), 0.5 + 0.8 * rng(), table);
  noiseAndLight(photo, rng);
  return toJpegBlob(photo, JPEG_QUALITY);
}
