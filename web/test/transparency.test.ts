import { describe, expect, it } from 'vitest';
import { ON_DEVICE_MODEL, TEACHER_MODEL } from '@tiza/shared';
import type { AttemptLog, BoxState, Reading, RoleAttempts } from '@tiza/shared';
import { transparencyCounts } from '../src/app/results/transparency';
import type { ReadingBatchDoc } from '../src/data/schema';

type BoxReading = Reading & { box: number };

function state(status: BoxState['status']): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates: [], resolvedBy: null, reason: null };
}

function attempts(failures: number): RoleAttempts {
  return { count: failures + 1, failures, nextAt: 0, exhausted: false, lastFailure: failures > 0 ? 'model_error' : null, models: ['gemini-3.5-flash-lite'] };
}

function batch(seat: number, readings: BoxReading[]): ReadingBatchDoc {
  return { ticketId: 'TCKT0001', seat, captureId: `cap-${seat}`, deviceId: 'dev-a', readings };
}

const nano = (box: number, raw: string): BoxReading => ({ box, readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at: 1 });
const view = (box: number, raw: string): BoxReading => ({ box, readerId: 'nano:boxes_view', kind: 'boxes_view', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at: 2 });
const cloud = (box: number, raw: string): BoxReading => ({ box, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw, at: 3 });
const recorded = (box: number, raw: string): BoxReading => ({ ...cloud(box, raw), source: 'RECORDED' });
const teacher = (box: number, raw: string): BoxReading => ({ box, readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: TEACHER_MODEL, raw, at: 9 });

describe('transparencyCounts', () => {
  it('cuenta los casilleros por cómo se resolvieron, un lote por llamada según su fuente y las fallas de los registros', () => {
    const states = [
      state('accepted'),
      state('accepted'),
      state('blank'),
      state('arbitrated'),
      state('reviewed'),
      state('reviewed'),
      state('pending'),
      state('disputed'),
      state('needs_review'),
      state('needs_review'),
    ];
    const batches = [
      batch(1, [nano(1, '3')]), // una llamada por casillero en el equipo
      batch(1, [nano(2, '4')]),
      batch(1, [view(1, '3'), view(2, '4')]), // una llamada por la vista de casilleros
      batch(2, [cloud(1, '5'), cloud(2, '6')]),
      batch(3, [recorded(1, '7'), recorded(2, '8')]),
      batch(2, [teacher(1, '5')]), // la lectura del docente no es una llamada: cuenta en `reviewed`
      batch(2, [teacher(2, '6')]),
    ];
    const logs: AttemptLog[] = [
      { 'cloud:boxes_view': attempts(2), 'cloud:boxes_view_reversed': attempts(0) },
      {},
      { 'nano:per_box#1': attempts(1) },
    ];

    expect(transparencyCounts(states, batches, logs)).toEqual({
      consensus: 3,
      arbitrated: 1,
      reviewed: 2,
      pending: 1,
      toReview: 3,
      calls: { ON_DEVICE: 3, IN_CLOUD: 1, RECORDED: 1, failed: 3 },
    });
  });

  it('sin casilleros ni lotes, todo en cero', () => {
    expect(transparencyCounts([], [], [])).toEqual({
      consensus: 0,
      arbitrated: 0,
      reviewed: 0,
      pending: 0,
      toReview: 0,
      calls: { ON_DEVICE: 0, IN_CLOUD: 0, RECORDED: 0, failed: 0 },
    });
  });
});
