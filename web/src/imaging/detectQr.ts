// The zxing-wasm types use the global `EmscriptenModule` from @types/emscripten (its peer dependency), which `types`
// in tsconfig.app.json leaves out. web/package.json declares it in devDependencies: `tsc -b` does not depend on npm
// having installed it incidentally with zxing-wasm.
/// <reference types="emscripten" />
import type { Point, QrDetection } from '@tiza/shared';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import readerWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { toImageData, type PixelBuffer } from './pixelBuffer';

// The .wasm comes from the site itself, bundled by Vite. Without this the library requests it from a CDN
// at run time (its default), and offline reading stops working.
prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) => (path.endsWith('.wasm') ? readerWasmUrl : prefix + path),
  },
});

// QR only, exhaustive search and several symbols (a photo may carry both corners and other slips).
const READER_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  maxNumberOfSymbols: 255,
};

/**
 * The photo's QRs with their corners in pixels, in the symbol's own order (TL, TR, BR, BL of the QR,
 * not of the image), each symbol only once. Browser only.
 */
export async function detectQrs(photo: PixelBuffer): Promise<QrDetection[]> {
  const results = await readBarcodes(toImageData(photo), READER_OPTIONS);
  return dedupeDetections(
    results
      .filter((r) => r.isValid)
      .map(({ text, position: p }) => ({
        text,
        corners: [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map(({ x, y }) => ({ x, y })),
      })),
  );
}

function centreOf(corners: Point[]): Point {
  const n = corners.length;
  return {
    x: corners.reduce((s, p) => s + p.x, 0) / n,
    y: corners.reduce((s, p) => s + p.y, 0) / n,
  };
}

/** Mean length of the polygon's sides, in pixels. */
function meanSide(corners: Point[]): number {
  const n = corners.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % n];
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sum / n;
}

/**
 * Leaves each symbol only once: two results with the same text whose centres are less than
 * half the detected side apart (that of the one already kept) are the same symbol, and the first is kept.
 */
export function dedupeDetections(detections: QrDetection[]): QrDetection[] {
  const kept: QrDetection[] = [];
  for (const d of detections) {
    const c = centreOf(d.corners);
    const repeated = kept.some((k) => {
      const kc = centreOf(k.corners);
      return k.text === d.text && Math.hypot(c.x - kc.x, c.y - kc.y) < meanSide(k.corners) / 2;
    });
    if (!repeated) kept.push(d);
  }
  return kept;
}
