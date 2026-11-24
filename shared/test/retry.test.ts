// shared/test/retry.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/retry.json';
import {
  CLOUD_TIMEOUT_MS,
  MAX_ATTEMPTS,
  MODEL_MIN_INTERVAL_MS,
  ON_DEVICE_TIMEOUT_MS,
  RETRYABLE_FAILURES,
  RETRY_WAITS_MS,
  attemptKey,
  pickModel,
  planSlip,
  recordAttempt,
} from '../src/index';

/** Freezes the object and everything that hangs from it: if the function modifies it, it throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

type PlanVector = (typeof vectors.planSlip)[number];

function plan(v: PlanVector, over: { boxes?: unknown[]; online?: boolean } = {}) {
  return planSlip(
    v.decision as never,
    (over.boxes ?? v.boxes) as never,
    v.log as never,
    v.lists,
    v.policy,
    over.online ?? v.online,
    v.now,
  );
}

describe('constants', () => {
  it('cap, waits, deadlines and interval per model', () => {
    expect(MAX_ATTEMPTS).toBe(4);
    expect(RETRY_WAITS_MS).toEqual([60000, 240000, 900000]);
    expect(RETRY_WAITS_MS).toHaveLength(MAX_ATTEMPTS - 1);
    expect(CLOUD_TIMEOUT_MS).toBe(60000);
    expect(ON_DEVICE_TIMEOUT_MS).toBe(120000);
    expect(MODEL_MIN_INTERVAL_MS).toBe(4000);
    expect(RETRYABLE_FAILURES).toEqual(['model_error', 'bad_json']);
  });
});

describe('attemptKey', () => {
  it('the views use the role; the per-box roles, the role and the number', () => {
    expect(attemptKey('cloud:boxes_view')).toBe('cloud:boxes_view');
    expect(attemptKey('cloud:boxes_view_reversed')).toBe('cloud:boxes_view_reversed');
    expect(attemptKey('nano:boxes_view', 3)).toBe('nano:boxes_view');
    expect(attemptKey('nano:per_box', 3)).toBe('nano:per_box#3');
    expect(attemptKey('cloud:arbiter', 2)).toBe('cloud:arbiter#2');
  });
  it('a per-box role without a number throws', () => {
    // With the message: an undefined `attemptKey` also throws, but a different error.
    expect(() => attemptKey('nano:per_box')).toThrow('the key of nano:per_box needs the box number');
    expect(() => attemptKey('cloud:arbiter')).toThrow('the key of cloud:arbiter needs the box number');
  });
});

describe('pickModel', () => {
  it.each(vectors.pickModel)('$name', (v) => {
    expect(pickModel(v.list, v.avoid, v.attempt)).toBe(v.expect);
  });
});

describe('recordAttempt', () => {
  it.each(vectors.recordAttempt)('$name', (v) => {
    const log = deepFreeze(structuredClone(v.log));
    expect(recordAttempt(log as never, v.key, v.outcome as never, v.model, v.now)).toEqual(v.expect);
    expect(log).toEqual(v.log);
  });
});

describe('planSlip', () => {
  it.each(vectors.planSlip)('$name', (v) => {
    expect(plan(v)).toEqual(v.expect);
  });
  it.each(vectors.planSlip)('$name, with the boxes in reverse order', (v) => {
    expect(plan(v, { boxes: [...v.boxes].reverse() })).toEqual(v.expect);
  });
  it.each(vectors.planSlip)('$name, with everything frozen', (v) => {
    expect(plan(deepFreeze(structuredClone(v)))).toEqual(v.expect);
  });
  it.each(vectors.planSlip)('$name: offline it plans no cloud call', (v) => {
    const { calls } = plan(v, { online: false });
    expect(calls.filter((c) => c.role.startsWith('cloud:'))).toEqual([]);
  });
  it('each view carries its own array of boxes', () => {
    const { calls } = plan(vectors.planSlip[0]); // #1: c and d, both with the 5
    expect(calls).toHaveLength(2);
    expect(calls[0].boxes).toEqual(calls[1].boxes);
    expect(calls[0].boxes).not.toBe(calls[1].boxes);
  });
});
