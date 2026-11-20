/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jpegSize } from '../src/capture/jpeg';
import { APP0_JFIF, baselineJpeg, jpegBytes, segment, sofPayload } from './jpegBytes';

describe('jpegSize: el tamaño de una foto JPEG leído de su SOF, sin decodificarla', () => {
  it('lee el SOF0 de un JPEG de base; una tabla de Huffman (C4) antes del SOF no es un SOF', () => {
    expect(jpegSize(baselineJpeg(4000, 3000))).toEqual({ width: 4000, height: 3000 });
  });

  it('lee el SOF2 de un JPEG progresivo y los demás SOF (C1, C3, C9, CF)', () => {
    for (const marker of [0xc2, 0xc1, 0xc3, 0xc9, 0xcf]) {
      expect(jpegSize(jpegBytes([APP0_JFIF, segment(marker, sofPayload(8160, 6120))])), marker.toString(16)).toEqual({ width: 8160, height: 6120 });
    }
  });

  it('saltea los segmentos EXIF, ICC y demás APP antes del SOF, y los bytes de relleno 0xFF antes de un marcador', () => {
    const exif = segment(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...new Array(40_000).fill(0xff)]);
    const icc = segment(0xe2, new Array(552).fill(0xd8));
    const restart = segment(0xdd, [0, 0]);
    const bytes = jpegBytes([APP0_JFIF, exif, icc, segment(0xea, new Array(766).fill(0xc0)), [0xff, 0xff], restart, segment(0xc0, sofPayload(1600, 1200))]);
    expect(jpegSize(bytes)).toEqual({ width: 1600, height: 1200 });
  });

  it('lee una foto real del iPhone 16, con EXIF y APP2 antes del SOF: 4032 x 3024 sin rotar', () => {
    const photo = readFileSync(new URL('../../eval/sets/E6/iphone16-up.jpg', import.meta.url));
    expect(jpegSize(new Uint8Array(photo))).toEqual({ width: 4032, height: 3024 });
    // captureSlip lee solo el principio del archivo: alcanza.
    expect(jpegSize(new Uint8Array(photo.subarray(0, 4096)))).toEqual({ width: 4032, height: 3024 });
  });

  it('truncado antes del SOF, o en medio de él → desconocido', () => {
    const bytes = baselineJpeg(4000, 3000);
    const sofAt = bytes.findIndex((b, i) => b === 0xff && bytes[i + 1] === 0xc0);
    for (const end of [0, 1, 2, 3, 10, sofAt, sofAt + 1, sofAt + 3, sofAt + 6, sofAt + 8]) {
      expect(jpegSize(bytes.subarray(0, end)), `cortado en ${end}`).toBeNull();
    }
    expect(jpegSize(bytes.subarray(0, sofAt + 9))).toEqual({ width: 4000, height: 3000 });
  });

  it('un segmento EXIF cuyo largo pasa el fin de los bytes → desconocido', () => {
    const big = segment(0xe1, new Array(1000).fill(0));
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, ...APP0_JFIF, ...big.slice(0, 500)]))).toBeNull();
  });

  it('lo que no es un JPEG → desconocido', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    expect(jpegSize(png)).toBeNull();
    expect(jpegSize(new Uint8Array())).toBeNull();
    expect(jpegSize(new TextEncoder().encode('no es una foto'))).toBeNull();
  });

  it('sin SOF antes de los datos (SOS o EOI), con bytes fuera de lugar o con alto 0 (DNL) → desconocido', () => {
    expect(jpegSize(jpegBytes([APP0_JFIF]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, ...APP0_JFIF, 0xff, 0xd9]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, ...APP0_JFIF, 0x12, 0x34, ...segment(0xc0, sofPayload(10, 10))]))).toBeNull();
    expect(jpegSize(Uint8Array.from([0xff, 0xd8, 0xff, 0x00, ...segment(0xc0, sofPayload(10, 10))]))).toBeNull();
    expect(jpegSize(jpegBytes([segment(0xc0, sofPayload(4000, 0))]))).toBeNull();
    expect(jpegSize(jpegBytes([segment(0xc0, sofPayload(0, 3000))]))).toBeNull();
  });
});
