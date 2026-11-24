import { describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { localReaderActiveWithin24h } from '../src/data/device';
import { claimDecision, currentReadings, parseReadingBatch, slipId, type DeviceDoc, type ReadingBatchDoc, type SlipDoc } from '../src/data/schema';

// device.ts imports the repository; here Firebase is not touched.
vi.mock('../src/firebase', () => ({}));

const cloud = (raw: string, at: number, model = 'gemini-3.5-flash-lite'): Reading => ({
  readerId: 'cloud:boxes_view',
  kind: 'boxes_view',
  source: 'IN_CLOUD',
  model,
  raw,
  at,
});
const nano = (raw: string, at: number): Reading => ({
  readerId: 'nano:per_box',
  kind: 'per_box',
  source: 'ON_DEVICE',
  model: 'gemini-nano',
  raw,
  ms: 900,
  at,
});

function slip(over: Partial<SlipDoc> = {}): SlipDoc {
  return {
    ticketId: 'TICKET01',
    seat: 3,
    captureId: 'c2',
    capturedAt: 1000,
    capturedBy: 'device-phone',
    boxCount: 5,
    refined: true,
    cropFlags: [false, false, false, false, false],
    boxFit: ['box', 'box', 'box', 'box', 'box'],
    sample: false,
    claim: null,
    attempts: { captureId: 'c2', log: {}, exhaustedBoxes: [] },
    ...over,
  };
}

describe('slipId', () => {
  it('is the ticket and the seat number', () => {
    expect(slipId('TICKET01', 7)).toBe('TICKET01-7');
    expect(slipId('AB12CD34', 12)).toBe('AB12CD34-12');
  });
});

describe('parseReadingBatch', () => {
  const base = { ticketId: 'TICKET01', seat: 3, captureId: 'c2', deviceId: 'device-pc' };

  it('a reading with at NaN is discarded and counted', () => {
    const result = parseReadingBatch({
      ...base,
      readings: [{ ...cloud('7', 1000), box: 1 }, { ...cloud('8', Number.NaN), box: 2 }],
    });
    expect(result).toEqual({ batch: { ...base, readings: [{ ...cloud('7', 1000), box: 1 }] }, dropped: 1 });
  });

  it('without captureId: null', () => {
    expect(parseReadingBatch({ ticketId: 'TICKET01', seat: 3, deviceId: 'device-pc', readings: [] })).toBeNull();
  });

  it('requires ticketId, seat and deviceId', () => {
    expect(parseReadingBatch({ ...base, ticketId: undefined, readings: [] })).toBeNull();
    expect(parseReadingBatch({ ...base, ticketId: '', readings: [] })).toBeNull();
    expect(parseReadingBatch({ ...base, seat: undefined, readings: [] })).toBeNull();
    expect(parseReadingBatch({ ...base, seat: 0, readings: [] })).toBeNull();
    expect(parseReadingBatch({ ...base, seat: 2.5, readings: [] })).toBeNull();
    expect(parseReadingBatch({ ...base, deviceId: 7, readings: [] })).toBeNull();
    expect(parseReadingBatch({ ...base, captureId: '', readings: [] })).toBeNull();
  });

  it('a document that is not an object, or without a list of readings: null', () => {
    expect(parseReadingBatch(null)).toBeNull();
    expect(parseReadingBatch('lote')).toBeNull();
    expect(parseReadingBatch([])).toBeNull();
    expect(parseReadingBatch({ ...base })).toBeNull();
    expect(parseReadingBatch({ ...base, readings: 'nada' })).toBeNull();
  });

  it('discards the box that is not an integer greater than or equal to 1, and the reading that parseReading rejects', () => {
    const result = parseReadingBatch({
      ...base,
      readings: [
        { ...nano('1', 10), box: 0 },
        { ...nano('2', 11), box: 1.5 },
        { ...nano('3', 12) },
        { ...nano('4', 13), box: '2' },
        { ...cloud('5', 14, 'gemini-nano'), box: 2 },
        'not a reading',
        { ...nano('6', 15), box: 4 },
      ],
    });
    expect(result).toEqual({ batch: { ...base, readings: [{ ...nano('6', 15), box: 4 }] }, dropped: 6 });
  });

  it('returns only the contract fields', () => {
    const result = parseReadingBatch({ ...base, extra: 'x', readings: [{ ...cloud('7', 1000), box: 1, extra: 'y' }] });
    expect(result).toEqual({ batch: { ...base, readings: [{ ...cloud('7', 1000), box: 1 }] }, dropped: 0 });
  });
});

describe('currentReadings', () => {
  it('keeps the current capture and groups by box', () => {
    const batches: ReadingBatchDoc[] = [
      { ticketId: 'TICKET01', seat: 3, captureId: 'c1', deviceId: 'device-pc', readings: [{ ...nano('1', 5), box: 1 }] },
      {
        ticketId: 'TICKET01',
        seat: 3,
        captureId: 'c2',
        deviceId: 'device-pc',
        readings: [{ ...nano('2', 20), box: 2 }, { ...nano('7', 21), box: 1 }],
      },
      { ticketId: 'TICKET01', seat: 3, captureId: 'c2', deviceId: 'device-phone', readings: [{ ...cloud('7', 30), box: 1 }] },
      { ticketId: 'TICKET01', seat: 4, captureId: 'c2', deviceId: 'device-pc', readings: [{ ...cloud('9', 40), box: 1 }] },
      { ticketId: 'OTHER001', seat: 3, captureId: 'c2', deviceId: 'device-pc', readings: [{ ...cloud('9', 41), box: 1 }] },
    ];
    const byBox = currentReadings(slip(), batches);
    expect([...byBox.keys()]).toEqual([1, 2]);
    expect(byBox.get(1)).toEqual([nano('7', 21), cloud('7', 30)]);
    expect(byBox.get(2)).toEqual([nano('2', 20)]);
  });

  it('without readings of the current capture: an empty map', () => {
    const old: ReadingBatchDoc = { ticketId: 'TICKET01', seat: 3, captureId: 'c1', deviceId: 'd', readings: [{ ...nano('1', 5), box: 1 }] };
    expect(currentReadings(slip(), [old]).size).toBe(0);
  });
});

describe('claimDecision', () => {
  const now = 100_000;

  it('without a claim: claim', () => {
    expect(claimDecision(slip(), 'c2', 'me', now)).toBe('claim');
  });

  it('with a current claim of its own: claim', () => {
    expect(claimDecision(slip({ claim: { deviceId: 'me', until: now + 60_000 } }), 'c2', 'me', now)).toBe('claim');
  });

  it('with a current claim of another device: taken', () => {
    expect(claimDecision(slip({ claim: { deviceId: 'other', until: now + 1 } }), 'c2', 'me', now)).toBe('taken');
  });

  it('with an expired claim of another device: claim (the edge until = now is already expired)', () => {
    expect(claimDecision(slip({ claim: { deviceId: 'other', until: now - 1 } }), 'c2', 'me', now)).toBe('claim');
    expect(claimDecision(slip({ claim: { deviceId: 'other', until: now } }), 'c2', 'me', now)).toBe('claim');
  });

  it('from an old capture: stale, even if nobody holds it', () => {
    expect(claimDecision(slip(), 'c1', 'me', now)).toBe('stale');
    expect(claimDecision(slip({ claim: { deviceId: 'other', until: now + 60_000 } }), 'c1', 'me', now)).toBe('stale');
  });
});

describe('localReaderActiveWithin24h', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 10 * DAY;
  const device = (over: Partial<DeviceDoc>): DeviceDoc => ({ kind: 'web_desktop', canReadLocal: true, lastActiveAt: now, ...over });

  it('a device that reads locally, active exactly 24 h ago, counts', () => {
    expect(localReaderActiveWithin24h([device({ lastActiveAt: now - DAY })], now)).toBe(true);
  });

  it('one millisecond more and it no longer does', () => {
    expect(localReaderActiveWithin24h([device({ lastActiveAt: now - DAY - 1 })], now)).toBe(false);
  });

  it('an active device that does not read locally does not count', () => {
    expect(localReaderActiveWithin24h([device({ canReadLocal: false, kind: 'web_mobile' })], now)).toBe(false);
  });

  it('one among several is enough; without devices, false', () => {
    expect(localReaderActiveWithin24h([device({ canReadLocal: false }), device({ lastActiveAt: now - 1000 })], now)).toBe(true);
    expect(localReaderActiveWithin24h([], now)).toBe(false);
  });
});
