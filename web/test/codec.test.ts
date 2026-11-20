import { describe, expect, it, vi } from 'vitest';
import { Bytes } from 'firebase/firestore';
import type { Misconception } from '@tiza/shared';
import {
  MAX_MISCONCEPTIONS,
  SLIP_IMAGES_MAX_BYTES,
  captureDocs,
  classFromData,
  classToData,
  fromBytes,
  nextUsage,
  noteFromData,
  noteToData,
  slipImagesByteSize,
  slipImagesFromData,
  slipImagesToData,
  toBytes,
  withNewMisconception,
  type CaptureImages,
  type CaptureSlip,
} from '../src/data/codec';
import * as codec from '../src/data/codec';
import * as repo from '../src/data/repo';
import type { ClassDoc, NoteDoc, SlipImagesDoc } from '../src/data/schema';

// Las funciones puras de codec.ts. Firestore, Auth y Remote Config se comprueban en el navegador (tarea 6).
vi.mock('../src/firebase', () => ({}));

describe('repo.ts vuelve a exportar codec.ts', () => {
  it('cada export de codec.ts sale igual de data/repo', () => {
    const fromRepo = repo as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(codec)) expect(fromRepo[name], name).toBe(value);
  });
});

const bytes = (...values: number[]) => new Uint8Array(values);

describe('Uint8Array y Bytes', () => {
  it('ida y vuelta', () => {
    const original = bytes(0, 1, 2, 254, 255);
    const stored = toBytes(original);
    expect(stored).toBeInstanceOf(Bytes);
    const back = fromBytes(stored);
    expect(back).toBeInstanceOf(Uint8Array);
    expect([...(back ?? [])]).toEqual([0, 1, 2, 254, 255]);
  });

  it('acepta una vista sobre parte de un buffer más grande', () => {
    const buffer = bytes(9, 9, 1, 2, 3, 9);
    const view = buffer.subarray(2, 5);
    expect([...(fromBytes(toBytes(view)) ?? [])]).toEqual([1, 2, 3]);
  });

  it('un valor que no es Bytes se lee como null', () => {
    expect(fromBytes(undefined)).toBeNull();
    expect(fromBytes(null)).toBeNull();
    expect(fromBytes('AAEC')).toBeNull();
    expect(fromBytes(bytes(1, 2))).toBeNull();
  });
});

describe('documentos con bytes', () => {
  const klass: ClassDoc = {
    name: '6° B',
    grade: '6',
    language: 'es',
    seatCount: 30,
    roster: bytes(5, 6, 7),
    createdAt: 1000,
    demo: false,
  };

  it('curso: roster en Bytes al escribir, Uint8Array al leer', () => {
    const data = classToData(klass);
    expect(data.roster).toBeInstanceOf(Bytes);
    expect(data.name).toBe('6° B');
    const back = classFromData(data);
    expect(back.roster).toBeInstanceOf(Uint8Array);
    expect(back).toEqual(klass);
  });

  it('curso sin lista cifrada: roster null', () => {
    const data = classToData({ ...klass, roster: null });
    expect(data.roster).toBeNull();
    expect(classFromData(data).roster).toBeNull();
    expect(classFromData({ ...data, roster: 'roto' }).roster).toBeNull();
  });

  const images: SlipImagesDoc = {
    ticketId: 'TICKET01',
    seat: 3,
    captureId: 'c2',
    boxesView: bytes(1, 2, 3),
    boxesViewReversed: bytes(3, 2, 1),
    boxes: [bytes(10), bytes(20, 21), bytes(30)],
    deleteAfter: null,
  };

  it('imágenes de la tira: ida y vuelta, con cada imagen en Bytes', () => {
    const data = slipImagesToData(images);
    expect(data.boxesView).toBeInstanceOf(Bytes);
    expect(data.boxesViewReversed).toBeInstanceOf(Bytes);
    expect((data.boxes as unknown[]).every((b) => b instanceof Bytes)).toBe(true);
    expect(slipImagesFromData(data)).toEqual(images);
    expect(slipImagesFromData({ ...data, deleteAfter: 5000 })).toEqual({ ...images, deleteAfter: 5000 });
  });

  it('imágenes con un campo de bytes roto: null', () => {
    const data = slipImagesToData(images);
    expect(slipImagesFromData({ ...data, boxesView: null })).toBeNull();
    expect(slipImagesFromData({ ...data, boxes: [data.boxesView, 'x'] })).toBeNull();
    expect(slipImagesFromData({ ...data, boxes: 'x' })).toBeNull();
  });

  const note: NoteDoc = {
    ticketId: 'TICKET01',
    classId: 'class-1',
    seat: 3,
    sealed: bytes(42, 43),
    kind: 'personal',
    source: 'ON_DEVICE',
    createdAt: 2000,
  };

  it('nota: sealed en Bytes y de vuelta', () => {
    const data = noteToData(note);
    expect(data.sealed).toBeInstanceOf(Bytes);
    expect(noteFromData(data)).toEqual(note);
    expect(noteFromData({ ...data, sealed: undefined })).toBeNull();
  });
});

describe('captureDocs', () => {
  const slip: CaptureSlip = {
    ticketId: 'TICKET01',
    seat: 3,
    captureId: 'c2',
    capturedAt: 1000,
    capturedBy: 'device-phone',
    boxCount: 2,
    refined: true,
    cropFlags: [false, true],
    boxFit: ['box', 'slip'],
    sample: false,
  };
  const images: CaptureImages = { boxesView: bytes(1), boxesViewReversed: bytes(2), boxes: [bytes(3), bytes(4)] };

  it('la tira sin reclamo y con un registro de intentos vacío de esta captura; las imágenes sin fecha de borrado', () => {
    expect(captureDocs(slip, images)).toEqual({
      id: 'TICKET01-3',
      slip: { ...slip, claim: null, attempts: { captureId: 'c2', log: {}, exhaustedBoxes: [] } },
      images: { ticketId: 'TICKET01', seat: 3, captureId: 'c2', ...images, deleteAfter: null },
    });
  });

  it('rechaza imágenes que no corresponden a la cantidad de casilleros', () => {
    expect(() => captureDocs(slip, { ...images, boxes: [bytes(3)] })).toThrow(/casilleros/);
  });

  it('rechaza imágenes que no entran en un documento', () => {
    const big = new Uint8Array(SLIP_IMAGES_MAX_BYTES);
    expect(() => captureDocs(slip, { ...images, boxesView: big })).toThrow(/bytes/);
  });
});

describe('slipImagesByteSize', () => {
  it('suma todas las imágenes', () => {
    expect(slipImagesByteSize({ boxesView: bytes(1, 2), boxesViewReversed: bytes(3), boxes: [bytes(4, 5, 6), bytes()] })).toBe(6);
  });

  it('el tope deja margen bajo 1 MiB para el resto del documento', () => {
    expect(SLIP_IMAGES_MAX_BYTES).toBeLessThan(1024 * 1024 - 16 * 1024);
  });
});

describe('withNewMisconception', () => {
  const m = (id: string): Misconception => ({ id, name: `n ${id}`, explanation: 'e', hint: 'h' });
  const fresh = { name: 'Suma los denominadores', explanation: 'Suma arriba y abajo.', hint: 'Mirá el denominador.' };

  it('sin errores, el id es m1', () => {
    expect(withNewMisconception([], fresh)).toEqual({ id: 'm1', misconceptions: [{ id: 'm1', ...fresh }] });
  });

  it('usa el menor m<k> libre y agrega al final', () => {
    const result = withNewMisconception([m('m1'), m('m3'), m('x')], fresh);
    expect(result.id).toBe('m2');
    expect(result.misconceptions.map((e) => e.id)).toEqual(['m1', 'm3', 'x', 'm2']);
  });

  it('ids de otra forma no ocupan lugar', () => {
    expect(withNewMisconception([m('frac-sum'), m('m01')], fresh).id).toBe('m1');
  });

  it(`con ${MAX_MISCONCEPTIONS} errores lanza y nombra el tope`, () => {
    expect(MAX_MISCONCEPTIONS).toBe(8);
    const full = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => m(`m${k}`));
    expect(() => withNewMisconception(full, fresh)).toThrow(/8/);
  });

  it('no modifica la lista recibida', () => {
    const list = [m('m1')];
    withNewMisconception(list, fresh);
    expect(list).toHaveLength(1);
  });
});

describe('nextUsage', () => {
  it('el mismo día suma una llamada', () => {
    expect(nextUsage({ day: '2026-11-20', calls: 4 }, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 5 });
  });

  it('otro día, o sin documento, empieza en 1', () => {
    expect(nextUsage({ day: '2026-11-19', calls: 80 }, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 1 });
    expect(nextUsage(null, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 1 });
  });

  it('un documento roto cuenta como sin documento', () => {
    expect(nextUsage({ day: '2026-11-20', calls: Number.NaN }, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 1 });
  });
});
