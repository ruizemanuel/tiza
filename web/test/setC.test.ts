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

/** 4000 etiquetas sintéticas, 400 de cada cifra, en un orden que no es el de las cifras. */
const LABELS = Uint8Array.from({ length: 4000 }, (_, i) => (i * 7) % 10);
const samplesOf = (seed: number) => planSetC(seed, LABELS).flatMap((s) => s.boxes.flatMap((b) => b.samples));

/** Un idx de bytes sin signo: dos ceros, el tipo 0x08, la cantidad de dimensiones, cada una en 32 bits big-endian, y los datos. */
function idx(dims: number[], data: number[], type = 0x08): Uint8Array {
  const header = new Uint8Array(4 + 4 * dims.length);
  const view = new DataView(header.buffer);
  header.set([0, 0, type, dims.length]);
  dims.forEach((d, k) => view.setUint32(4 + 4 * k, d));
  return Uint8Array.from([...header, ...data]);
}

/** `n` imágenes de 28 x 28 tal como las guarda EMNIST (traspuestas): la `i` lleva `i + 1` en la fila 0, columnas 0 a 2. */
function emnistImages(n: number): Uint8Array {
  const data = new Array<number>(n * 28 * 28).fill(0);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) data[i * 784 + c] = i + 1;
  return idx([n, 28, 28], data);
}

describe('planSetC', () => {
  it('planSetC con la misma semilla da las mismas tiras', () => {
    expect(planSetC(20261123, LABELS)).toEqual(planSetC(20261123, LABELS));
  });

  it('40 tiras de 5 casilleros integer, entre 15 y 25 en blanco', () => {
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

  it('cada casillero escrito tiene de 1 a 3 cifras y lo esperado es su número', () => {
    const written = planSetC(20261123, LABELS).flatMap((s) => s.boxes).filter((b) => b.expected !== '');
    for (const b of written) {
      expect(b.samples.length).toBeGreaterThanOrEqual(1);
      expect(b.samples.length).toBeLessThanOrEqual(3);
      expect(b.expected).toBe(b.samples.map((i) => LABELS[i]).join(''));
      expect(b.expected, `${b.id}: un número de varias cifras no empieza con 0`).toMatch(/^(0|[1-9][0-9]{0,2})$/);
      expect(normalizeAnswer('integer', b.expected)).toEqual({ kind: 'value', canonical: String(Number(b.expected)) });
    }
    // Las tres cantidades de cifras aparecen.
    expect(new Set(written.map((b) => b.samples.length))).toEqual(new Set([1, 2, 3]));
  });

  it('dos semillas distintas dan índices de EMNIST distintos', () => {
    expect(samplesOf(1)).not.toEqual(samplesOf(2));
  });

  it('ninguna muestra se usa dos veces en el conjunto', () => {
    const samples = samplesOf(20261123);
    expect(new Set(samples).size).toBe(samples.length);
  });

  it('lanza si las etiquetas no traen alguna cifra, no alcanzan, o no son cifras', () => {
    expect(() => planSetC(1, Uint8Array.from({ length: 4000 }, (_, i) => i % 9))).toThrow(/9/);
    expect(() => planSetC(1, Uint8Array.from({ length: 30 }, (_, i) => i % 10))).toThrow(RangeError);
    expect(() => planSetC(1, [...LABELS, 10])).toThrow(RangeError);
  });

  it('expectedFromSetC: el archivo de lo esperado de planRun, sin problemas, con el N.º de cada tira', () => {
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
  it('parseIdx lee las dimensiones y los bytes de un idx de bytes sin signo', () => {
    expect(parseIdx(idx([3], [7, 0, 9]))).toEqual({ dims: [3], data: Uint8Array.from([7, 0, 9]) });
    const images = parseIdx(idx([2, 2, 3], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    expect(images.dims).toEqual([2, 2, 3]);
    expect([...images.data]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('parseIdx rechaza otro tipo de dato, un largo que no cierra o un encabezado incompleto', () => {
    expect(() => parseIdx(idx([2], [1, 2], 0x0d))).toThrow(/tipo/);
    expect(() => parseIdx(idx([3], [1, 2]))).toThrow(/bytes/);
    expect(() => parseIdx(idx([2], [1, 2, 3]))).toThrow(/bytes/);
    expect(() => parseIdx(Uint8Array.from([0, 0, 8, 2, 0, 0, 0, 1]))).toThrow(/encabezado/);
    expect(() => parseIdx(Uint8Array.from([1, 0, 8, 1, 0, 0, 0, 0]))).toThrow(/idx/);
  });

  it('digitSource endereza cada muestra (EMNIST la guarda traspuesta) y da su etiqueta', () => {
    const digits = digitSource(parseIdx(emnistImages(2)), parseIdx(idx([2], [4, 9])));
    expect([...digits.labels]).toEqual([4, 9]);
    const second = digits.image(1);
    expect(second).toHaveLength(784);
    // Lo guardado en la fila 0, columnas 0 a 2, queda en la columna 0, filas 0 a 2.
    for (let r = 0; r < 28; r++) {
      for (let c = 0; c < 28; c++) expect(second[r * 28 + c], `(${r}, ${c})`).toBe(c === 0 && r < 3 ? 2 : 0);
    }
    expect(() => digits.image(2)).toThrow(RangeError);
  });

  it('digitSource rechaza imágenes y etiquetas de distinta cantidad, otro tamaño o una etiqueta que no es cifra', () => {
    expect(() => digitSource(parseIdx(emnistImages(2)), parseIdx(idx([3], [1, 2, 3])))).toThrow(/2.*3|3.*2/);
    expect(() => digitSource(parseIdx(idx([1, 2, 2], [0, 0, 0, 0])), parseIdx(idx([1], [1])))).toThrow(/28/);
    expect(() => digitSource(parseIdx(emnistImages(1)), parseIdx(idx([1], [12])))).toThrow(/12/);
  });

  it('gunzip descomprime un .gz, como los archivos de EMNIST', async () => {
    const bytes = idx([3], [7, 0, 9]);
    expect(await gunzip(new Uint8Array(gzipSync(bytes)))).toEqual(bytes);
  });
});

describe('foto', () => {
  const BOX = boxRects(LAYOUT_T1, 5)[2];
  const SAFE_MM = LAYOUT_T1.cropInset + 1.5;

  it('inkBounds: el rectángulo con tinta de una muestra, o null si está vacía', () => {
    const image = new Uint8Array(784);
    image[5 * 28 + 9] = 40;
    image[20 * 28 + 3] = 255;
    expect(inkBounds(image)).toEqual({ x0: 3, y0: 5, x1: 10, y1: 21 });
    expect(inkBounds(new Uint8Array(784))).toBeNull();
  });

  it('las cifras quedan dentro del casillero, a 3 mm o más de su borde impreso, en orden y sin pisarse', () => {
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
          expect(p.x, `semilla ${seed}`).toBeGreaterThanOrEqual(BOX.x + SAFE_MM - 1e-9);
          expect(p.x, `semilla ${seed}`).toBeLessThanOrEqual(BOX.x + BOX.w - SAFE_MM + 1e-9);
          expect(p.y, `semilla ${seed}`).toBeGreaterThanOrEqual(BOX.y + SAFE_MM - 1e-9);
          expect(p.y, `semilla ${seed}`).toBeLessThanOrEqual(BOX.y + BOX.h - SAFE_MM + 1e-9);
        }
        expect(Math.abs(g.angle)).toBeLessThanOrEqual((7 * Math.PI) / 180);
        // Cada cifra empieza a la derecha de donde termina la anterior.
        const left = Math.min(...corners.map((p) => p.x));
        expect(left, `semilla ${seed}`).toBeGreaterThan(right);
        right = Math.max(...corners.map((p) => p.x));
      });
    }
  });

  it('la perspectiva gira la tira hasta 2° y la deja entera en la foto, a unos 12 px/mm', () => {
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
      // El giro en el plano, más lo poco que suma la perspectiva a un borde.
      expect(Math.abs(angle(corners[0], corners[1]))).toBeLessThanOrEqual(2.5);
      expect(Math.abs(angle(corners[3], corners[2]))).toBeLessThanOrEqual(2.5);
      const scale = photoScaleAt(slipToPhoto, boxesViewRect(LAYOUT_T1, 5));
      expect(scale).toBeGreaterThan(11.5);
      expect(scale).toBeLessThan(12.5);
    }
  });

  it('con esa perspectiva y esas cifras, la tira se endereza y se refina con sus bordes, sin recortes a revisión', () => {
    for (const seed of [1, 2]) {
      const rng = seededRandom(seed);
      // La tira a 10 px/mm con el trazo impreso real, y de cada cifra, todo el rectángulo que ocupa girada, en tinta.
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
      if (!r.ok) throw new Error(`semilla ${seed}: ${r.reason}`);
      expect([r.slip.ticketId, r.slip.seat]).toEqual(['SETC0001', 3]);
      expect(r.slip.refinement?.refined, `semilla ${seed}`).toBe(true);
      expect(r.slip.cropFlags, `semilla ${seed}`).toEqual([false, false, false, false, false]);
    }
  });
});

describe('informe', () => {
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
  /** Las filas de las dos corridas para un casillero. `raws`: Nano por casillero, Nano vista, nube vista, nube invertida. */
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
    // Nano lee dos veces «401»: un error silencioso de la receta local.
    both('setc-1.jpg', 'N1-C3', '407', ['401', '401', '407', '407']),
    // La vista de Nano lee «36»: la receta local no lo acepta; con la lectura 2 en la nube, sí.
    both('setc-1.jpg', 'N1-C4', '35', ['35', '36', '35', '35']),
    // Su recorte tiene un borde impreso: va a revisión aunque las lecturas coincidan.
    both('setc-1.jpg', 'N1-C5', '12', ['12', '12', '12', '12']),
  ];
  const runs = (o: Partial<SetCRunRecord> = {}) =>
    ({ local: run('local', PAIRS.map((p) => p.local), o), cloud: run('cloud', PAIRS.map((p) => p.cloud), o) });

  it('setCReport compone las tres maneras de leer con las marcas de las corridas, por cifras y por ajuste del recorte', () => {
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
      blanco: { rows: 1, autoAccepted: 1, silentErrors: 0 },
    });
    expect(cloud.byFit).toEqual({ box: { rows: 4, autoAccepted: 3, silentErrors: 0 }, slip: { rows: 1, autoAccepted: 1, silentErrors: 0 } });
    expect(nano).toMatchObject({ acceptedBoxes: 2, upperBound: null, silentErrors: [{ photo: 'setc-1.jpg', boxId: 'N1-C3', expected: '407', got: '401' }] });
    expect(nano.byDigits[3]).toEqual({ rows: 1, autoAccepted: 1, silentErrors: 1 });
    expect(mixed).toMatchObject({ acceptedBoxes: 2, upperBound: 1.5, silentErrors: [] });
    // Sin partes, sin opciones sin letra y sin refinado: el conjunto C no tiene nada de eso.
    expect(Object.keys(report)).toEqual(['seed', 'runs', 'compositions']);
    const md = setCMarkdown(report);
    expect(md).toContain('# Conjunto C: informe');
    expect(md).toContain('Todo el conjunto es la parte que se mide: con él no se ajustó ninguna instrucción ni ningún umbral.');
    expect(md).toContain('| cloud | 5 | 4 | 4 (80.0%) | 3 | 0 | 100.0% (3/3) | 1 (1) | 0 |');
    expect(md).toContain('- `local_nano_nano` · setc-1.jpg N1-C3: esperado «407», aceptado «401»');
  });

  it('el Markdown de una corrida parcial dice las tiras y los casilleros que leyó cada corrida, no las 40 del plan', () => {
    // La local leyó una tira; la de nube, dos (la segunda, con un casillero escrito y cuatro en blanco).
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
    expect(md).toContain('local `C-local-2026-11-25-pc.json` (1 tira y 5 casilleros leídos,');
    expect(md).toContain('nube `C-cloud-2026-11-25-pc.json` (2 tiras y 10 casilleros leídos,');
    // De 40 solo habla el plan.
    expect(md.match(/40 tiras/g)).toEqual(['40 tiras']);
    expect(md).toContain('el plan de la semilla 20261123 tiene 40 tiras de 5 casilleros enteros');
    // Las filas de la tira que solo leyó la nube quedan pendientes en las composiciones locales: se cuentan igual.
    expect(report.compositions.cloud.rows).toBe(10);
    expect(report.compositions.local_nano_nano.summary.byStatus).toMatchObject({ pending: 5 });
  });

  it('setCReport rechaza corridas de otro conjunto o receta, de semillas distintas, o que leyeron recortes distintos', () => {
    const { local, cloud } = runs();
    expect(() => setCReport({ local: { ...local, set: 'B' }, cloud })).toThrow(
      'B-local-2026-11-25-pc.json: no es una corrida del conjunto C con la receta local');
    expect(() => setCReport({ local: cloud, cloud })).toThrow('no es una corrida del conjunto C con la receta local');
    expect(() => setCReport({ local, cloud: { ...cloud, rectification: 'raw' } })).toThrow(
      'C-cloud-2026-11-25-pc.json: se leyó con raw y tiras de 5 casilleros; el informe pide refined y 5');
    expect(() => setCReport({ local, cloud: { ...cloud, seed: 1 } })).toThrow('las corridas son de las semillas 20261123 (local) y 1 (nube)');
    expect(() => setCReport({ local, cloud: { ...cloud, boxFit: {} } })).toThrow(
      'C-cloud-2026-11-25-pc.json: no guardó el ajuste de los recortes (boxFit) de setc-1.jpg');
    expect(() => setCReport({ local, cloud: { ...cloud, cropFlags: { 'setc-1.jpg': [false, false, false, false, false] } } })).toThrow(
      'setc-1.jpg: las corridas no leyeron los mismos recortes');
    expect(() => setCReport({ local, cloud })).not.toThrow();
  });
});
