import { afterEach, expect, it, vi } from 'vitest';
import {
  MAX_DECODED_PIXELS,
  PhotoTooLargeError,
  fileToPixelBuffer,
  flattenOnWhite,
  type PixelBuffer,
} from '../src/imaging/pixelBuffer';

it('flattenOnWhite: alpha 0 becomes white, alpha 128 blends with white, and everything ends up opaque', () => {
  const buf: PixelBuffer = {
    width: 4,
    height: 1,
    data: new Uint8ClampedArray([10, 20, 30, 0, 0, 0, 0, 128, 255, 0, 0, 128, 40, 50, 60, 255]),
  };
  const out = flattenOnWhite(buf);
  expect([out.width, out.height]).toEqual([4, 1]);
  // c · a / 255 + 255 · (1 − a / 255): with a = 128, black gives 127 and 255 stays 255.
  expect(Array.from(out.data)).toEqual([255, 255, 255, 255, 127, 127, 127, 255, 255, 127, 127, 255, 40, 50, 60, 255]);
  expect(buf.data[3]).toBe(0); // the original does not change
});

// fileToPixelBuffer uses createImageBitmap and OffscreenCanvas, which Node does not have: here they are fakes.

interface FakeBitmap { width: number; height: number; close: () => void }

/** A fake decoder: `decoded`, the bitmap or the error of createImageBitmap; `pixels`, what the canvas reads. */
function stubBrowser(decoded: FakeBitmap | Error, pixels = new Uint8ClampedArray([255, 255, 255, 255])) {
  const drawn: [number, number][] = [];
  vi.stubGlobal('createImageBitmap', async () => {
    if (decoded instanceof Error) throw decoded;
    return decoded;
  });
  vi.stubGlobal('OffscreenCanvas', class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return {
        imageSmoothingQuality: 'low',
        drawImage: () => drawn.push([this.width, this.height]),
        getImageData: () => ({ data: pixels }),
      };
    }
  });
  return drawn;
}

const bitmap = (width: number, height: number): FakeBitmap => ({ width, height, close: vi.fn() });

afterEach(() => {
  vi.unstubAllGlobals();
});

it('fileToPixelBuffer: if it cannot be decoded, it throws naming the type, with the browser error as the cause', async () => {
  const cause = new Error('The source image cannot be decoded.');
  stubBrowser(cause);
  const error = await fileToPixelBuffer(new Blob([], { type: 'image/heic' })).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/type: image\/heic/);
  expect((error as Error).cause).toBe(cause);
});

it('fileToPixelBuffer: a photo above MAX_DECODED_PIXELS throws before it is drawn; one of exactly 40 MP does not', async () => {
  expect(MAX_DECODED_PIXELS).toBe(40_000_000);
  const big = bitmap(8001, 5000);
  const drawn = stubBrowser(big);
  const error = await fileToPixelBuffer(new Blob([])).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PhotoTooLargeError);
  expect((error as Error).message).toBe('La foto es demasiado grande: usá el modo de 12 MP de la cámara');
  expect(drawn).toEqual([]);
  expect(big.close).toHaveBeenCalled();

  const limit = bitmap(8000, 5000);
  const drawnAtLimit = stubBrowser(limit);
  const buf = await fileToPixelBuffer(new Blob([]));
  // The reduction to MAX_PHOTO_SIDE stays the same.
  expect([buf.width, buf.height]).toEqual([4096, 2560]);
  expect(drawnAtLimit).toEqual([[4096, 2560]]);
  expect(limit.close).toHaveBeenCalled();
});

it('fileToPixelBuffer: an image with transparency is composited over white and made opaque', async () => {
  stubBrowser(bitmap(2, 1), new Uint8ClampedArray([0, 0, 0, 0, 255, 0, 0, 128]));
  const buf = await fileToPixelBuffer(new Blob([], { type: 'image/png' }));
  expect(Array.from(buf.data)).toEqual([255, 255, 255, 255, 255, 127, 127, 255]);
});
