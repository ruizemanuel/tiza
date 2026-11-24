import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  LAYOUT_T1,
  applyHomography,
  boxRects,
  boxesViewRect,
  normalizeAnswer,
  qrCorners,
  resolveBox,
  solveHomography,
  summarizeRun,
  type EvalRow,
  type Point,
  type Reading,
} from '@tiza/shared';
import type { BoxFit } from '../src/imaging/boxFit';
import { rectifyFromDetections } from '../src/imaging/rectifySlip';
import { photoScaleAt, warpRegion } from '../src/imaging/warp';
import { expectedBoxes, expectedProblems } from '../src/lab/photoBatch';
import { digitSource, expectedFromSetC, gunzip, parseIdx, planSetC, seededRandom, setCPhotoName } from '../src/lab/setC';
import { inkBounds, photoGeometry, placeDigits } from '../src/lab/setCPhoto';
import { setCMarkdown, setCReport, type SetCRunRecord } from '../src/lab/setCReport';
import { INK, PX, blankPhoto, drawBoxes, fillRect } from './slipPhoto';

/** 4000 synthetic labels, 400 of each digit, in an order that is not the order of the digits. */
const LABELS = Uint8Array.from({ length: 4000 }, (_, i) => (i * 7) % 10);
const samplesOf = (seed: number) => planSetC(seed, LABELS).flatMap((s) => s.boxes.flatMap((b) => b.samples));

/** An idx of unsigned bytes: two zeros, the type 0x08, the number of dimensions, each one as 32-bit big-endian, and the data. */
function idx(dims: number[], data: number[], type = 0x08): Uint8Array {
  const header = new Uint8Array(4 + 4 * dims.length);
  const view = new DataView(header.buffer);
  header.set([0, 0, type, dims.length]);
  dims.forEach((d, k) => view.setUint32(4 + 4 * k, d));
  return Uint8Array.from([...header, ...data]);
}

/** `n` images of 28 x 28 as EMNIST stores them (transposed): image `i` carries `i + 1` in row 0, columns 0 to 2. */
function emnistImages(n: number): Uint8Array {
  const data = new Array<number>(n * 28 * 28).fill(0);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) data[i * 784 + c] = i + 1;
  return idx([n, 28, 28], data);
}

describe('planSetC', () => {
  it('planSetC with the same seed gives the same slips', () => {
    expect(planSetC(20261123, LABELS)).toEqual(planSetC(20261123, LABELS));
  });

  it('40 slips of 5 integer boxes, between 15 and 25 blank', () => {
    const slips = planSetC(20261123, LABELS);
    expect(slips.map((s) => s.seat)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    for (const s of slips) {
      expect(s.ticketId).toBe('SETC0001');
      expect(s.boxes.map((b) => b.n)).toEqual([1, 2, 3, 4, 5]);
      expect(s.boxes.map((b) => b.id)).toEqual(s.boxes.map((b) => `N${s.seat}-C${b.n}`));
      expect(new Set(s.boxes.map((b) => b.type))).toEqual(new Set(['integer']));
    }
    for (const seed of [1, 2, 3, 20261123]) {
      const blanks = planSetC(seed, LABELS).flatMap((s) => s.boxes).filter((b) => b.expected === '');
      expect(blanks.length).toBeGreaterThanOrEqual(15);
      expect(blanks.length).toBeLessThanOrEqual(25);
      for (const b of blanks) expect(b.samples).toEqual([]);
    }
  });

  it('each written box has 1 to 3 digits and what is expected is its number', () => {
    const written = planSetC(20261123, LABELS).flatMap((s) => s.boxes).filter((b) => b.expected !== '');
    for (const b of written) {
      expect(b.samples.length).toBeGreaterThanOrEqual(1);
      expect(b.samples.length).toBeLessThanOrEqual(3);
      expect(b.expected).toBe(b.samples.map((i) => LABELS[i]).join(''));
      expect(b.expected, `${b.id}: a multi-digit number does not start with 0`).toMatch(/^(0|[1-9][0-9]{0,2})$/);
      expect(normalizeAnswer('integer', b.expected)).toEqual({ kind: 'value', canonical: String(Number(b.expected)) });
    }
    // All three digit counts appear.
    expect(new Set(written.map((b) => b.samples.length))).toEqual(new Set([1, 2, 3]));
  });

  it('two different seeds give different EMNIST indices', () => {
    expect(samplesOf(1)).not.toEqual(samplesOf(2));
  });

  it('no sample is used twice in the set', () => {
    const samples = samplesOf(20261123);
    expect(new Set(samples).size).toBe(samples.length);
  });

  it('throws if the labels lack some digit, are not enough, or are not digits', () => {
    expect(() => planSetC(1, Uint8Array.from({ length: 4000 }, (_, i) => i % 9))).toThrow(/9/);
    expect(() => planSetC(1, Uint8Array.from({ length: 30 }, (_, i) => i % 10))).toThrow(RangeError);
    expect(() => planSetC(1, [...LABELS, 10])).toThrow(RangeError);
  });

  it('expectedFromSetC: the file of what is expected for planRun, without problems, with the seat of each slip', () => {
    const slips = planSetC(20261123, LABELS);
    const file = expectedFromSetC(slips);
    expect(file.ticketId).toBe('SETC0001');
    expect(file.boxes).toHaveLength(200);
    expect(expectedProblems(file)).toEqual([]);
    const match = expectedBoxes(file, 'SETC0001', 7, 5);
    expect(match).toEqual({ ok: true, boxes: slips[6].boxes.map((b) => ({ id: b.id, expected: b.expected, type: 'integer' })) });
    expect(setCPhotoName(7)).toBe('setc-7.jpg');
  });
});

describe('EMNIST', () => {
  it('parseIdx reads the dimensions and the bytes of an unsigned-byte idx', () => {
    expect(parseIdx(idx([3], [7, 0, 9]))).toEqual({ dims: [3], data: Uint8Array.from([7, 0, 9]) });
    const images = parseIdx(idx([2, 2, 3], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    expect(images.dims).toEqual([2, 2, 3]);
    expect([...images.data]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('parseIdx rejects another data type, a length that does not add up or an incomplete header', () => {
    expect(() => parseIdx(idx([2], [1, 2], 0x0d))).toThrow(/type/);
    expect(() => parseIdx(idx([3], [1, 2]))).toThrow(/bytes/);
    expect(() => parseIdx(idx([2], [1, 2, 3]))).toThrow(/bytes/);
    expect(() => parseIdx(Uint8Array.from([0, 0, 8, 2, 0, 0, 0, 1]))).toThrow(/header/);
    expect(() => parseIdx(Uint8Array.from([1, 0, 8, 1, 0, 0, 0, 0]))).toThrow(/idx/);
  });

  it('digitSource straightens each sample (EMNIST stores it transposed) and gives its label', () => {
    const digits = digitSource(parseIdx(emnistImages(2)), parseIdx(idx([2], [4, 9])));
    expect([...digits.labels]).toEqual([4, 9]);
    const second = digits.image(1);
    expect(second).toHaveLength(784);
    // What was stored in row 0, columns 0 to 2, ends up in column 0, rows 0 to 2.
    for (let r = 0; r < 28; r++) {
      for (let c = 0; c < 28; c++) expect(second[r * 28 + c], `(${r}, ${c})`).toBe(c === 0 && r < 3 ? 2 : 0);
    }
    expect(() => digits.image(2)).toThrow(RangeError);
  });

  it('digitSource rejects images and labels of different counts, another size or a label that is not a digit', () => {
    expect(() => digitSource(parseIdx(emnistImages(2)), parseIdx(idx([3], [1, 2, 3])))).toThrow(/2.*3|3.*2/);
    expect(() => digitSource(parseIdx(idx([1, 2, 2], [0, 0, 0, 0])), parseIdx(idx([1], [1])))).toThrow(/28/);
    expect(() => digitSource(parseIdx(emnistImages(1)), parseIdx(idx([1], [12])))).toThrow(/12/);
  });

  it('gunzip decompresses a .gz, like the EMNIST files', async () => {
    const bytes = idx([3], [7, 0, 9]);
    expect(await gunzip(new Uint8Array(gzipSync(bytes)))).toEqual(bytes);
  });
});

describe('photo', () => {
  const BOX = boxRects(LAYOUT_T1, 5)[2];
  const SAFE_MM = LAYOUT_T1.cropInset + 1.5;

  it('inkBounds: the rectangle with ink of a sample, or null if it is empty', () => {
    const image = new Uint8Array(784);
    image[5 * 28 + 9] = 40;
    image[20 * 28 + 3] = 255;
    expect(inkBounds(image)).toEqual({ x0: 3, y0: 5, x1: 10, y1: 21 });
    expect(inkBounds(new Uint8Array(784))).toBeNull();
  });

  it('the digits stay inside the box, 3 mm or more from its printed border, in order and without overlapping', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rng = seededRandom(seed);
      const count = 1 + (seed % 3);
      const bounds = Array.from({ length: count }, () => {
        const x0 = Math.floor(rng() * 10);
        const y0 = Math.floor(rng() * 6);
        return { x0, y0, x1: x0 + 3 + Math.floor(rng() * (25 - x0)), y1: y0 + 10 + Math.floor(rng() * (18 - y0)) };
      });
      const glyphs = placeDigits(BOX, bounds, rng);
      expect(glyphs).toHaveLength(count);
      let right = -Infinity;
      glyphs.forEach((g, k) => {
        const b = bounds[k];
        const [hw, hh] = [((b.x1 - b.x0) * g.mmPerPx) / 2, ((b.y1 - b.y0) * g.mmPerPx) / 2];
        const [cos, sin] = [Math.cos(g.angle), Math.sin(g.angle)];
        const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => ({ x: g.cx + x * cos - y * sin, y: g.cy + x * sin + y * cos }));
        for (const p of corners) {
          expect(p.x, `seed ${seed}`).toBeGreaterThanOrEqual(BOX.x + SAFE_MM - 1e-9);
          expect(p.x, `seed ${seed}`).toBeLessThanOrEqual(BOX.x + BOX.w - SAFE_MM + 1e-9);
          expect(p.y, `seed ${seed}`).toBeGreaterThanOrEqual(BOX.y + SAFE_MM - 1e-9);
          expect(p.y, `seed ${seed}`).toBeLessThanOrEqual(BOX.y + BOX.h - SAFE_MM + 1e-9);
        }
        expect(Math.abs(g.angle)).toBeLessThanOrEqual((7 * Math.PI) / 180);
        // Each digit starts to the right of where the previous one ends.
        const left = Math.min(...corners.map((p) => p.x));
        expect(left, `seed ${seed}`).toBeGreaterThan(right);
        right = Math.max(...corners.map((p) => p.x));
      });
    }
  });

  it('the perspective rotates the slip up to 2° and keeps it whole in the photo, at about 12 px/mm', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { width, height, degrees, slipToPhoto } = photoGeometry(seededRandom(seed));
      for (const d of Object.values(degrees)) expect(Math.abs(d)).toBeLessThanOrEqual(2);
      const { w, h } = LAYOUT_T1.slip;
      const corners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }].map((p) => applyHomography(slipToPhoto, p));
      for (const p of corners) {
        expect(p.x).toBeGreaterThan(0);
        expect(p.x).toBeLessThan(width);
        expect(p.y).toBeGreaterThan(0);
        expect(p.y).toBeLessThan(height);
      }
      const angle = (a: Point, b: Point) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      // The in-plane rotation, plus the little the perspective adds to an edge.
      expect(Math.abs(angle(corners[0], corners[1]))).toBeLessThanOrEqual(2.5);
      expect(Math.abs(angle(corners[3], corners[2]))).toBeLessThanOrEqual(2.5);
      const scale = photoScaleAt(slipToPhoto, boxesViewRect(LAYOUT_T1, 5));
      expect(scale).toBeGreaterThan(11.5);
      expect(scale).toBeLessThan(12.5);
    }
  });

  it('with that perspective and those digits, the slip is straightened and refined with its edges, without crops to review', () => {
    for (const seed of [1, 2]) {
      const rng = seededRandom(seed);
      // The slip at 10 px/mm with the real printed stroke, and for each digit, the whole rectangle it occupies rotated, in ink.
      const slip = blankPhoto();
      drawBoxes(slip);
      for (const box of boxRects(LAYOUT_T1, 5)) {
        const bounds = [{ x0: 4, y0: 3, x1: 24, y1: 25 }, { x0: 9, y0: 4, x1: 17, y1: 24 }, { x0: 2, y0: 2, x1: 26, y1: 26 }];
        placeDigits(box, bounds, rng).forEach((g, k) => {
          const [hw, hh] = [((bounds[k].x1 - bounds[k].x0) * g.mmPerPx) / 2, ((bounds[k].y1 - bounds[k].y0) * g.mmPerPx) / 2];
          const [cos, sin] = [Math.abs(Math.cos(g.angle)), Math.abs(Math.sin(g.angle))];
          const [rw, rh] = [hw * cos + hh * sin, hw * sin + hh * cos];
          fillRect(slip, { x: g.cx - rw, y: g.cy - rh, w: 2 * rw, h: 2 * rh }, INK);
        });
      }
      const { width, height, corners, slipToPhoto } = photoGeometry(rng);
      const { w, h } = LAYOUT_T1.slip;
      const photoToSlip = solveHomography([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]
        .map((p, k) => ({ from: corners[k], to: { x: p.x * PX, y: p.y * PX } })));
      const photo = warpRegion(slip, photoToSlip, { x: 0, y: 0, w: width, h: height }, 1);
      const detections = (['A', 'B'] as const).map((k) => ({
        text: `T1:SETC0001:3:${k}`,
        corners: qrCorners(LAYOUT_T1, k).map((p) => applyHomography(slipToPhoto, p)),
      }));
      const r = rectifyFromDetections(photo, detections, 5);
      if (!r.ok) throw new Error(`seed ${seed}: ${r.reason}`);
      expect([r.slip.ticketId, r.slip.seat]).toEqual(['SETC0001', 3]);
      expect(r.slip.refinement?.refined, `seed ${seed}`).toBe(true);
      expect(r.slip.cropFlags, `seed ${seed}`).toEqual([false, false, false, false, false]);
    }
  });
});

describe('report', () => {
  type Primary = 'nano:per_box' | 'nano:boxes_view' | 'cloud:boxes_view' | 'cloud:boxes_view_reversed';
  const MODEL: Record<Primary, string> = {
    'nano:per_box': 'gemini-nano',
    'nano:boxes_view': 'gemini-nano',
    'cloud:boxes_view': 'gemini-3.1-flash-lite',
    'cloud:boxes_view_reversed': 'gemini-3.5-flash-lite',
  };
  const read = (readerId: Primary, raw: string): Reading => ({
    readerId,
    kind: readerId === 'nano:per_box' ? 'per_box' : 'boxes_view',
    source: readerId.startsWith('nano:') ? 'ON_DEVICE' : 'IN_CLOUD',
    model: MODEL[readerId],
    raw,
    ms: 5,
    at: 1,
  });
  const row = (sheet: string, boxId: string, expected: string, readings: Reading[]): EvalRow =>
    ({ sheet, boxId, type: 'integer', expected, readings, state: resolveBox('integer', readings, { arbiterAutoAccept: false }) });
  /** The rows of the two runs for one box. `raws`: Nano per box, Nano view, cloud view, cloud reversed. */
  const both = (sheet: string, boxId: string, expected: string, [a, b, c, d]: [string, string, string, string]) => ({
    local: row(sheet, boxId, expected, [read('nano:per_box', a), read('nano:boxes_view', b)]),
    cloud: row(sheet, boxId, expected, [read('cloud:boxes_view', c), read('cloud:boxes_view_reversed', d)]),
  });
  const EQUIVALENCE = { acceptEquivalentFractions: false };
  const FLAGS = { 'setc-1.jpg': [false, false, false, false, true] };
  const FITS: Record<string, BoxFit[]> = { 'setc-1.jpg': ['box', 'box', 'box', 'slip', 'box'] };
  const run = (recipe: 'local' | 'cloud', rows: EvalRow[], o: Partial<SetCRunRecord> = {}): SetCRunRecord => ({
    set: 'C',
    recipe,
    arbiter: false,
    models: { readerA: 'gemini-3.1-flash-lite', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.5-flash-lite' },
    equivalence: EQUIVALENCE,
    device: 'pc',
    startedAt: '2026-11-25T12:00:00.000Z',
    finishedAt: '2026-11-25T13:00:00.000Z',
    error: null,
    pauseS: 0,
    calls: recipe === 'local' ? 6 : 2,
    rows,
    summary: summarizeRun(rows, EQUIVALENCE),
    failures: [],
    seed: 20261123,
    rectification: 'refined',
    boxCount: 5,
    cropFlags: FLAGS,
    boxFit: FITS,
    ...o,
  });
  const PAIRS = [
    both('setc-1.jpg', 'N1-C1', '7', ['7', '7', '7', '7']),
    both('setc-1.jpg', 'N1-C2', '', ['', '', '', '']),
    // Nano reads "401" twice: a silent error of the local recipe.
    both('setc-1.jpg', 'N1-C3', '407', ['401', '401', '407', '407']),
    // The Nano view reads "36": the local recipe does not accept it; with reading 2 in the cloud, it does.
    both('setc-1.jpg', 'N1-C4', '35', ['35', '36', '35', '35']),
    // Its crop has a printed edge: it goes to review even if the readings agree.
    both('setc-1.jpg', 'N1-C5', '12', ['12', '12', '12', '12']),
  ];
  const runs = (o: Partial<SetCRunRecord> = {}) =>
    ({ local: run('local', PAIRS.map((p) => p.local), o), cloud: run('cloud', PAIRS.map((p) => p.cloud), o) });

  it('setCReport composes the three ways of reading with the flags of the runs, by digits and by crop fit', () => {
    const report = setCReport(runs());
    expect(report.seed).toBe(20261123);
    expect(report.runs.local).toEqual(
      { file: 'C-local-2026-11-25-pc.json', startedAt: '2026-11-25T12:00:00.000Z', calls: 6, failures: 0, photos: 1, boxes: 5 });
    const { cloud, local_nano_nano: nano, local_nano_cloud: mixed } = report.compositions;
    expect(cloud).toMatchObject({ rows: 5, writtenBoxes: 4, acceptedBoxes: 3, upperBound: 1, blankBoxes: { boxes: 1, acceptedBlank: 1 }, silentErrors: [] });
    expect(cloud.summary.byStatus).toMatchObject({ accepted: 3, blank: 1, needs_review: 1 });
    expect(cloud.byDigits).toEqual({
      1: { rows: 1, autoAccepted: 1, silentErrors: 0 },
      2: { rows: 2, autoAccepted: 1, silentErrors: 0 },
      3: { rows: 1, autoAccepted: 1, silentErrors: 0 },
      blank: { rows: 1, autoAccepted: 1, silentErrors: 0 },
    });
    expect(cloud.byFit).toEqual({ box: { rows: 4, autoAccepted: 3, silentErrors: 0 }, slip: { rows: 1, autoAccepted: 1, silentErrors: 0 } });
    expect(nano).toMatchObject({ acceptedBoxes: 2, upperBound: null, silentErrors: [{ photo: 'setc-1.jpg', boxId: 'N1-C3', expected: '407', got: '401' }] });
    expect(nano.byDigits[3]).toEqual({ rows: 1, autoAccepted: 1, silentErrors: 1 });
    expect(mixed).toMatchObject({ acceptedBoxes: 2, upperBound: 1.5, silentErrors: [] });
    // No parts, no choices without a letter and no refinement: set C has none of that.
    expect(Object.keys(report)).toEqual(['seed', 'runs', 'compositions']);
    const md = setCMarkdown(report);
    expect(md).toContain('# Set C: report');
    expect(md).toContain('The whole set is the measured part: no instruction or threshold was tuned with it.');
    expect(md).toContain('| cloud | 5 | 4 | 4 (80.0%) | 3 | 0 | 100.0% (3/3) | 1 (1) | 0 |');
    expect(md).toContain('- `local_nano_nano` · setc-1.jpg N1-C3: expected "407", accepted "401"');
  });

  it('the Markdown of a partial run says the slips and boxes each run read, not the 40 of the plan', () => {
    // The local run read one slip; the cloud run, two (the second, with one written box and four blank).
    const second = [both('setc-2.jpg', 'N2-C1', '3', ['3', '3', '3', '3']),
      ...[2, 3, 4, 5].map((n) => both('setc-2.jpg', `N2-C${n}`, '', ['', '', '', '']))];
    const flags = { ...FLAGS, 'setc-2.jpg': [false, false, false, false, false] };
    const fits: Record<string, BoxFit[]> = { ...FITS, 'setc-2.jpg': ['box', 'box', 'box', 'box', 'box'] };
    const report = setCReport({
      local: run('local', PAIRS.map((p) => p.local)),
      cloud: run('cloud', [...PAIRS, ...second].map((p) => p.cloud), { cropFlags: flags, boxFit: fits }),
    });
    expect(report.runs.local).toMatchObject({ photos: 1, boxes: 5 });
    expect(report.runs.cloud).toMatchObject({ photos: 2, boxes: 10 });
    const md = setCMarkdown(report);
    expect(md).toContain('local `C-local-2026-11-25-pc.json` (1 slip and 5 boxes read,');
    expect(md).toContain('cloud `C-cloud-2026-11-25-pc.json` (2 slips and 10 boxes read,');
    // Only the plan speaks of 40.
    expect(md.match(/40 slips/g)).toEqual(['40 slips']);
    expect(md).toContain('the plan for seed 20261123 has 40 slips of 5 integer boxes');
    // The rows of the slip that only the cloud run read stay pending in the local compositions: they are counted anyway.
    expect(report.compositions.cloud.rows).toBe(10);
    expect(report.compositions.local_nano_nano.summary.byStatus).toMatchObject({ pending: 5 });
  });

  it('setCReport rejects runs of another set or recipe, of different seeds, or that read different crops', () => {
    const { local, cloud } = runs();
    expect(() => setCReport({ local: { ...local, set: 'B' }, cloud })).toThrow(
      'B-local-2026-11-25-pc.json: it is not a set C run with recipe local');
    expect(() => setCReport({ local: cloud, cloud })).toThrow('it is not a set C run with recipe local');
    expect(() => setCReport({ local, cloud: { ...cloud, rectification: 'raw' } })).toThrow(
      'C-cloud-2026-11-25-pc.json: it was read with raw and slips of 5 boxes; the report requires refined and 5');
    expect(() => setCReport({ local, cloud: { ...cloud, seed: 1 } })).toThrow('the runs are of seeds 20261123 (local) and 1 (cloud)');
    expect(() => setCReport({ local, cloud: { ...cloud, boxFit: {} } })).toThrow(
      'C-cloud-2026-11-25-pc.json: it did not save the fit of the crops (boxFit) of setc-1.jpg');
    expect(() => setCReport({ local, cloud: { ...cloud, cropFlags: { 'setc-1.jpg': [false, false, false, false, false] } } })).toThrow(
      'setc-1.jpg: the runs did not read the same crops');
    expect(() => setCReport({ local, cloud })).not.toThrow();
  });
});
