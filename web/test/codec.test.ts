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

// The pure functions of codec.ts. Firestore, Auth and Remote Config are checked in the browser (task 6).
vi.mock('../src/firebase', () => ({}));

describe('repo.ts re-exports codec.ts', () => {
  it('each export of codec.ts comes out of data/repo the same', () => {
    const fromRepo = repo as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(codec)) expect(fromRepo[name], name).toBe(value);
  });
});

const bytes = (...values: number[]) => new Uint8Array(values);

describe('Uint8Array and Bytes', () => {
  it('round trip', () => {
    const original = bytes(0, 1, 2, 254, 255);
    const stored = toBytes(original);
    expect(stored).toBeInstanceOf(Bytes);
    const back = fromBytes(stored);
    expect(back).toBeInstanceOf(Uint8Array);
    expect([...(back ?? [])]).toEqual([0, 1, 2, 254, 255]);
  });

  it('accepts a view over part of a larger buffer', () => {
    const buffer = bytes(9, 9, 1, 2, 3, 9);
    const view = buffer.subarray(2, 5);
    expect([...(fromBytes(toBytes(view)) ?? [])]).toEqual([1, 2, 3]);
  });

  it('a value that is not Bytes reads as null', () => {
    expect(fromBytes(undefined)).toBeNull();
    expect(fromBytes(null)).toBeNull();
    expect(fromBytes('AAEC')).toBeNull();
    expect(fromBytes(bytes(1, 2))).toBeNull();
  });
});

describe('documents with bytes', () => {
  const klass: ClassDoc = {
    name: '6° B',
    grade: '6',
    language: 'es',
    seatCount: 30,
    roster: bytes(5, 6, 7),
    createdAt: 1000,
    demo: false,
  };

  it('class: roster as Bytes when writing, Uint8Array when reading', () => {
    const data = classToData(klass);
    expect(data.roster).toBeInstanceOf(Bytes);
    expect(data.name).toBe('6° B');
    const back = classFromData(data);
    expect(back.roster).toBeInstanceOf(Uint8Array);
    expect(back).toEqual(klass);
  });

  it('class without an encrypted list: roster null', () => {
    const data = classToData({ ...klass, roster: null });
    expect(data.roster).toBeNull();
    expect(classFromData(data).roster).toBeNull();
    expect(classFromData({ ...data, roster: 'broken' }).roster).toBeNull();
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

  it('slip images: round trip, with each image as Bytes', () => {
    const data = slipImagesToData(images);
    expect(data.boxesView).toBeInstanceOf(Bytes);
    expect(data.boxesViewReversed).toBeInstanceOf(Bytes);
    expect((data.boxes as unknown[]).every((b) => b instanceof Bytes)).toBe(true);
    expect(slipImagesFromData(data)).toEqual(images);
    expect(slipImagesFromData({ ...data, deleteAfter: 5000 })).toEqual({ ...images, deleteAfter: 5000 });
  });

  it('images with a broken bytes field: null', () => {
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

  it('note: sealed as Bytes and back', () => {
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

  it('the slip without a claim and with an empty attempt log for this capture; the images without a deletion date', () => {
    expect(captureDocs(slip, images)).toEqual({
      id: 'TICKET01-3',
      slip: { ...slip, claim: null, attempts: { captureId: 'c2', log: {}, exhaustedBoxes: [] } },
      images: { ticketId: 'TICKET01', seat: 3, captureId: 'c2', ...images, deleteAfter: null },
    });
  });

  it('rejects images that do not match the number of boxes', () => {
    expect(() => captureDocs(slip, { ...images, boxes: [bytes(3)] })).toThrow(/box images/);
  });

  it('rejects images that do not fit in a document', () => {
    const big = new Uint8Array(SLIP_IMAGES_MAX_BYTES);
    expect(() => captureDocs(slip, { ...images, boxesView: big })).toThrow(/bytes/);
  });
});

describe('slipImagesByteSize', () => {
  it('adds up all the images', () => {
    expect(slipImagesByteSize({ boxesView: bytes(1, 2), boxesViewReversed: bytes(3), boxes: [bytes(4, 5, 6), bytes()] })).toBe(6);
  });

  it('the cap leaves headroom under 1 MiB for the rest of the document', () => {
    expect(SLIP_IMAGES_MAX_BYTES).toBeLessThan(1024 * 1024 - 16 * 1024);
  });
});

describe('withNewMisconception', () => {
  const m = (id: string): Misconception => ({ id, name: `n ${id}`, explanation: 'e', hint: 'h' });
  const fresh = { name: 'Suma los denominadores', explanation: 'Suma arriba y abajo.', hint: 'Mirá el denominador.' };

  it('with no misconceptions, the id is m1', () => {
    expect(withNewMisconception([], fresh)).toEqual({ id: 'm1', misconceptions: [{ id: 'm1', ...fresh }] });
  });

  it('uses the lowest free m<k> and appends at the end', () => {
    const result = withNewMisconception([m('m1'), m('m3'), m('x')], fresh);
    expect(result.id).toBe('m2');
    expect(result.misconceptions.map((e) => e.id)).toEqual(['m1', 'm3', 'x', 'm2']);
  });

  it('ids of another form do not take up a slot', () => {
    expect(withNewMisconception([m('frac-sum'), m('m01')], fresh).id).toBe('m1');
  });

  it(`with ${MAX_MISCONCEPTIONS} misconceptions it throws and names the cap`, () => {
    expect(MAX_MISCONCEPTIONS).toBe(8);
    const full = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => m(`m${k}`));
    expect(() => withNewMisconception(full, fresh)).toThrow(/8/);
  });

  it('does not modify the received list', () => {
    const list = [m('m1')];
    withNewMisconception(list, fresh);
    expect(list).toHaveLength(1);
  });
});

describe('nextUsage', () => {
  it('the same day adds one call', () => {
    expect(nextUsage({ day: '2026-11-20', calls: 4 }, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 5 });
  });

  it('another day, or without a document, starts at 1', () => {
    expect(nextUsage({ day: '2026-11-19', calls: 80 }, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 1 });
    expect(nextUsage(null, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 1 });
  });

  it('a broken document counts as no document', () => {
    expect(nextUsage({ day: '2026-11-20', calls: Number.NaN }, '2026-11-20')).toEqual({ day: '2026-11-20', calls: 1 });
  });
});
