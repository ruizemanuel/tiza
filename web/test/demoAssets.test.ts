import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { parseReadingBatch } from '../src/data/schema';
import type { ReadingBatchDoc, SlipDoc } from '../src/data/schema';
import { DEMO_PHOTOS, loadRecordedReadings } from '../src/demo/demoAssets';
import { DEMO_TICKET_ID } from '../src/demo/demoTicket';
import { recordedFromBatches, recordedSummary } from '../src/lab/recordedExport';
import { recordedBatch } from '../src/reading/recorded';
import type { RecordedReadings } from '../src/reading/recorded';

/*
 * Las fotos de ejemplo y la lectura grabada de la demo. Los archivos los agrega el controlador después (paso 6): acá
 * `fetch` está simulado, y nada necesita que existan.
 */

type BoxReading = Reading & { box: number };

const A = 'gemini-3.1-flash-lite';
const B = 'gemini-3.5-flash-lite';

function read(box: number, readerId: Reading['readerId'], raw: string, over: Partial<BoxReading> = {}): BoxReading {
  const kind = readerId === 'cloud:arbiter' ? 'arbiter' : readerId === 'nano:per_box' ? 'per_box' : readerId === 'teacher' ? 'teacher' : 'boxes_view';
  const source = readerId === 'teacher' ? 'TEACHER' : readerId.startsWith('nano:') ? 'ON_DEVICE' : 'IN_CLOUD';
  const model = readerId === 'teacher' ? 'teacher' : readerId.startsWith('nano:') ? 'gemini-nano' : readerId === 'cloud:boxes_view' ? A : B;
  return { box, readerId, kind, source, model, raw, ms: 900, at: 1000 + box, ...over };
}

function slipDoc(seat: number, captureId: string, boxCount = 2): SlipDoc {
  return {
    ticketId: DEMO_TICKET_ID,
    seat,
    captureId,
    capturedAt: 10,
    capturedBy: 'dev-1',
    boxCount,
    refined: true,
    cropFlags: Array.from({ length: boxCount }, () => false),
    boxFit: Array.from({ length: boxCount }, () => 'box' as const),
    sample: true,
    claim: null,
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
  };
}

const batch = (slip: SlipDoc, readings: BoxReading[], captureId = slip.captureId): ReadingBatchDoc => ({
  ticketId: slip.ticketId,
  seat: slip.seat,
  captureId,
  deviceId: 'dev-1',
  readings,
});

/** `fetch` contesta este cuerpo (o falla) para la lectura grabada. */
function serve(body: string | null, status = 200) {
  const fetchMock = vi.fn(async () => {
    if (body === null) throw new TypeError('Failed to fetch');
    return new Response(body, { status });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('DEMO_PHOTOS', () => {
  it('las 12 tiras en orden de lista: del iPhone, salvo la 4 y la 7, del Moto', () => {
    expect(DEMO_PHOTOS).toEqual([
      '/demo/photos/iphone16-1.jpg',
      '/demo/photos/iphone16-2.jpg',
      '/demo/photos/iphone16-3.jpg',
      '/demo/photos/motog32-4.jpg',
      '/demo/photos/iphone16-5.jpg',
      '/demo/photos/iphone16-6.jpg',
      '/demo/photos/motog32-7.jpg',
      '/demo/photos/iphone16-8.jpg',
      '/demo/photos/iphone16-9.jpg',
      '/demo/photos/iphone16-10.jpg',
      '/demo/photos/iphone16-11.jpg',
      '/demo/photos/iphone16-12.jpg',
    ]);
  });
});

describe('loadRecordedReadings', () => {
  const good: RecordedReadings = {
    ticketId: DEMO_TICKET_ID,
    slips: { '1': [read(1, 'cloud:boxes_view', '5/6'), read(1, 'cloud:boxes_view_reversed', '5/6')] },
  };

  it('lee /demo/recorded.json', async () => {
    const fetchMock = serve(JSON.stringify(good));
    expect(await loadRecordedReadings()).toEqual(good);
    expect(fetchMock).toHaveBeenCalledWith('/demo/recorded.json', { signal: expect.any(AbortSignal) });
  });

  it('sin el archivo, sin red, con otra cosa que JSON (la página de la app) o de otro ticket: null', async () => {
    serve('no existe', 404);
    expect(await loadRecordedReadings()).toBeNull();
    serve(null);
    expect(await loadRecordedReadings()).toBeNull();
    serve('<!doctype html><html></html>');
    expect(await loadRecordedReadings()).toBeNull();
    serve(JSON.stringify({ ...good, ticketId: 'K7M2Q9XA' }));
    expect(await loadRecordedReadings()).toBeNull();
    serve(JSON.stringify({ ticketId: DEMO_TICKET_ID, slips: [] }));
    expect(await loadRecordedReadings()).toBeNull();
  });

  it('descarta cada lectura que no es de las dos vistas de nube o no cumple el contrato, y los números de lista raros', async () => {
    serve(
      JSON.stringify({
        ticketId: DEMO_TICKET_ID,
        slips: {
          '1': [
            read(1, 'cloud:boxes_view', '5/6'),
            read(1, 'cloud:arbiter', '5/6'),
            read(1, 'nano:per_box', '5/6'),
            read(1, 'teacher', '5/6'),
            read(0, 'cloud:boxes_view', '5/6'),
            { ...read(2, 'cloud:boxes_view', 'A'), box: '2' },
            read(2, 'cloud:boxes_view_reversed', 'A', { model: 'gemini-nano' }),
            { ...read(2, 'cloud:boxes_view_reversed', 'A'), at: undefined },
            read(2, 'cloud:boxes_view_reversed', 'A'),
          ],
          '2': [read(1, 'cloud:arbiter', 'A')],
          x: [read(1, 'cloud:boxes_view', '5/6')],
          '07': [read(1, 'cloud:boxes_view', '5/6')],
        },
      }),
    );
    expect(await loadRecordedReadings()).toEqual({
      ticketId: DEMO_TICKET_ID,
      slips: { '1': [read(1, 'cloud:boxes_view', '5/6'), read(2, 'cloud:boxes_view_reversed', 'A')] },
    });
  });

  it('sin ninguna lectura válida: null', async () => {
    serve(JSON.stringify({ ticketId: DEMO_TICKET_ID, slips: { '1': [read(1, 'cloud:arbiter', 'A')] } }));
    expect(await loadRecordedReadings()).toBeNull();
  });
});

describe('exportar y volver a cargar la lectura grabada', () => {
  const s1 = slipDoc(1, 'c1');
  const s2 = slipDoc(2, 'c2');
  const s3 = slipDoc(3, 'c3');
  const batches = [
    batch(s1, [read(1, 'cloud:boxes_view', '5/6'), read(2, 'cloud:boxes_view', 'A'), read(1, 'nano:per_box', '5/6')]),
    batch(s1, [read(1, 'cloud:boxes_view_reversed', '5/6'), read(2, 'cloud:boxes_view_reversed', 'A'), read(1, 'cloud:arbiter', '5/6')]),
    batch(s1, [read(1, 'teacher', '5/6'), read(2, 'cloud:boxes_view', 'B', { source: 'RECORDED' })]),
    // Otra captura del 1: no cuenta.
    batch(s1, [read(1, 'cloud:boxes_view', '2/5')], 'old'),
    // El 2 tiene una sola vista del casillero 2.
    batch(s2, [read(1, 'cloud:boxes_view', '1/2'), read(1, 'cloud:boxes_view_reversed', '1/2', { model: A }), read(2, 'cloud:boxes_view', '15')]),
  ];

  it('de la captura vigente de cada tira, solo las lecturas de nube de las dos vistas, por número de lista', () => {
    const rec = recordedFromBatches(DEMO_TICKET_ID, [s2, s1, s3], batches);
    expect(rec).toEqual({
      ticketId: DEMO_TICKET_ID,
      slips: {
        '1': [read(1, 'cloud:boxes_view', '5/6'), read(2, 'cloud:boxes_view', 'A'), read(1, 'cloud:boxes_view_reversed', '5/6'), read(2, 'cloud:boxes_view_reversed', 'A')],
        '2': [read(1, 'cloud:boxes_view', '1/2'), read(1, 'cloud:boxes_view_reversed', '1/2', { model: A }), read(2, 'cloud:boxes_view', '15')],
      },
    });
  });

  it('el resumen: casilleros con las dos vistas, modelos, y los números que faltan o están incompletos', () => {
    const rec = recordedFromBatches(DEMO_TICKET_ID, [s1, s2, s3], batches);
    expect(recordedSummary(rec, [s1, s2, s3], [1, 2, 3, 4])).toEqual({
      rows: [
        { seat: 1, boxCount: 2, complete: 2, models: [A, B] },
        { seat: 2, boxCount: 2, complete: 1, models: [A] },
      ],
      missing: [3, 4],
      incomplete: [2],
    });
  });

  it('lo exportado, cargado y pasado por recordedBatch, da un lote que parseReadingBatch acepta entero, todo grabado', async () => {
    const rec = recordedFromBatches(DEMO_TICKET_ID, [s1, s2], batches);
    serve(JSON.stringify(rec));
    const loaded = await loadRecordedReadings();
    expect(loaded).toEqual(rec);
    for (const slip of [s1, s2]) {
      const out = recordedBatch(loaded!, { ...slip, captureId: 'sample-capture', sample: true }, 'dev-2', 5000);
      const parsed = parseReadingBatch(out);
      expect(parsed?.dropped).toBe(0);
      expect(parsed?.batch.readings.length).toBe(rec.slips[String(slip.seat)].length);
      expect(parsed?.batch.readings.every((r) => r.source === 'RECORDED')).toBe(true);
      expect(parsed?.batch.captureId).toBe('sample-capture');
    }
  });
});
