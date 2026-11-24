/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jpegSize } from '../src/capture/jpeg';
import { APP0_JFIF, baselineJpeg, jpegBytes, segment, sofPayload } from './jpegBytes';

describe('jpegSize: the size of a JPEG photo read from its SOF, without decoding it', () => {
  it('reads the SOF0 of a baseline JPEG; a Huffman table (C4) before the SOF is not a SOF', () => {
    expect(jpegSize(baselineJpeg(4000, 3000))).toEqual({ width: 4000, height: 3000 });
  });

  it('reads the SOF2 of a progressive JPEG and the other SOFs (C1, C3, C9, CF)', () => {
    for (const marker of [0xc2, 0xc1, 0xc3, 0xc9, 0xcf]) {
      expect(jpegSize(jpegBytes([APP0_JFIF, segment(marker, sofPayload(8160, 6120))])), marker.toString(16)).toEqual({ width: 8160, height: 6120 });
    }
  });

  it('skips the EXIF, ICC and other APP segments before the SOF, and the 0xFF fill bytes before a marker', () => {
    const exif = segment(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...new Array(40_000).fill(0xff)]);
    const icc = segment(0xe2, new Array(552).fill(0xd8));
    const restart = segment(0xdd, [0, 0]);
    const bytes = jpegBytes([APP0_JFIF, exif, icc, segment(0xea, new Array(766).fill(0xc0)), [0xff, 0xff], restart, segment(0xc0, sofPayload(1600, 1200))]);
    expect(jpegSize(bytes)).toEqual({ width: 1600, height: 1200 });
  });

  it('reads a real iPhone 16 photo, with EXIF and APP2 before the SOF: 4032 x 3024 unrotated', () => {
    const photo = readFileSync(new URL('../../eval/sets/E6/iphone16-up.jpg', import.meta.url));
    expect(jpegSize(new Uint8Array(photo))).toEqual({ width: 4032, height: 3024 });
    // captureSlip reads only the start of the file: that is enough.
    expect(jpegSize(new Uint8Array(photo.subarray(0, 4096)))).toEqual({ width: 4032, height: 3024 });
  });

  it('truncated before the SOF, or in the middle of it → unknown', () => {
    const bytes = baselineJpeg(4000, 3000);
    const sofAt = bytes.findIndex((b, i) => b === 0xff && bytes[i + 1] === 0xc0);
    for (const end of [0, 1, 2, 3, 10, sofAt, sofAt + 1, sofAt + 3, sofAt + 6, sofAt + 8]) {
      expect(jpegSize(bytes.subarray(0, end)), `cut at ${end}`).toBeNull();
    }
    expect(jpegSize(bytes.subarray(0, sofAt + 9))).toEqual({ width: 4000, height: 3000 });
  });

  it('an EXIF segment whose length goes past the end of the bytes → unknown', () => {
    const big = segment(0xe1, new Array(1000).fill(0));
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, ...APP0_JFIF, ...big.slice(0, 500)]))).toBeNull();
  });

  it('what is not a JPEG → unknown', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    expect(jpegSize(png)).toBeNull();
    expect(jpegSize(new Uint8Array())).toBeNull();
    expect(jpegSize(new TextEncoder().encode('not a photo'))).toBeNull();
  });

  it('without a SOF before the data (SOS or EOI), with bytes out of place or with height 0 (DNL) → unknown', () => {
    expect(jpegSize(jpegBytes([APP0_JFIF]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, ...APP0_JFIF, 0xff, 0xd9]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, ...APP0_JFIF, 0x12, 0x34, ...segment(0xc0, sofPayload(10, 10))]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, 0xff, 0x00, ...segment(0xc0, sofPayload(10, 10))]))).toBeNull();
    expect(jpegSize(jpegBytes([segment(0xc0, sofPayload(4000, 0))]))).toBeNull();
    expect(jpegSize(jpegBytes([segment(0xc0, sofPayload(0, 3000))]))).toBeNull();
  });
});
