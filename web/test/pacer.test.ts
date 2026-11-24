import { expect, it } from 'vitest';
import { MODEL_MIN_INTERVAL_MS } from '@tiza/shared';
import { createPacer } from '../src/reading/pacer';

/** A clock that records each wait and fulfils it right away, without moving the time: the test does the advancing. */
function recordingClock(start = 1000) {
  const clock = {
    t: start,
    sleeps: [] as number[],
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.sleeps.push(ms);
    },
  };
  return clock;
}

it('the first call to a model does not wait', async () => {
  const clock = recordingClock();
  await createPacer(clock)('gemini-3.5-flash-lite');
  expect(clock.sleeps).toEqual([]);
});

it('the second call to the same model waits up to 4000 ms after the first', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await pace('gemini-3.5-flash-lite');
  clock.t += 1500;
  await pace('gemini-3.5-flash-lite');
  expect(MODEL_MIN_INTERVAL_MS).toBe(4000);
  expect(clock.sleeps).toEqual([2500]);
});

it('another model does not wait', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await pace('gemini-3.5-flash-lite');
  await pace('gemini-3.1-flash-lite');
  expect(clock.sleeps).toEqual([]);
});

it('if 4000 ms have already passed it does not wait', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await pace('gemini-3.5-flash-lite');
  clock.t += 4000;
  await pace('gemini-3.5-flash-lite');
  expect(clock.sleeps).toEqual([]);
});

it('three simultaneous calls to the same model start at 0, 4000 and 8000 ms', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await Promise.all([pace('m'), pace('m'), pace('m')]);
  expect(clock.sleeps).toEqual([4000, 8000]);
});

it('the interval can be changed', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock, 1000);
  await pace('m');
  await pace('m');
  expect(clock.sleeps).toEqual([1000]);
});
