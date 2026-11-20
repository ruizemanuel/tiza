// Los tipos de zxing-wasm usan el global `EmscriptenModule` de @types/emscripten (su dependencia par), que `types` de
// tsconfig.app.json deja afuera. web/package.json lo declara en devDependencies: `tsc -b` no depende de que npm lo
// haya instalado de rebote con zxing-wasm.
/// <reference types="emscripten" />
import type { Point, QrDetection } from '@tiza/shared';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import readerWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { toImageData, type PixelBuffer } from './pixelBuffer';

// El .wasm sale del propio sitio, empaquetado por Vite. Sin esto la biblioteca lo pide a una CDN
// en tiempo de ejecución (su valor por defecto), y la lectura sin conexión deja de andar.
prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) => (path.endsWith('.wasm') ? readerWasmUrl : prefix + path),
  },
});

// Solo QR, búsqueda exhaustiva y varios símbolos (una foto puede traer las dos esquinas y otras tiras).
const READER_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  maxNumberOfSymbols: 255,
};

/**
 * QR de la foto con sus esquinas en píxeles, en el orden propio del símbolo (TL, TR, BR, BL del QR,
 * no de la imagen), cada símbolo una sola vez. Solo navegador.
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

/** Largo medio de los lados del polígono, en píxeles. */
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
 * Deja cada símbolo una sola vez: dos resultados con el mismo texto cuyos centros distan menos de
 * la mitad del lado detectado (el del que ya quedó) son el mismo símbolo, y se conserva el primero.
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
