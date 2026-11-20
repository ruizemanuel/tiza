import { expect, it } from 'vitest';
import { MODEL_MIN_INTERVAL_MS } from '@tiza/shared';
import { createPacer } from '../src/reading/pacer';

/** Un reloj que anota cada espera y la cumple enseguida, sin mover la hora: el avance lo hace la prueba. */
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

it('la primera llamada a un modelo no espera', async () => {
  const clock = recordingClock();
  await createPacer(clock)('gemini-3.5-flash-lite');
  expect(clock.sleeps).toEqual([]);
});

it('la segunda llamada al mismo modelo espera hasta 4000 ms después de la primera', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await pace('gemini-3.5-flash-lite');
  clock.t += 1500;
  await pace('gemini-3.5-flash-lite');
  expect(MODEL_MIN_INTERVAL_MS).toBe(4000);
  expect(clock.sleeps).toEqual([2500]);
});

it('otro modelo no espera', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await pace('gemini-3.5-flash-lite');
  await pace('gemini-3.1-flash-lite');
  expect(clock.sleeps).toEqual([]);
});

it('si ya pasaron 4000 ms no espera', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await pace('gemini-3.5-flash-lite');
  clock.t += 4000;
  await pace('gemini-3.5-flash-lite');
  expect(clock.sleeps).toEqual([]);
});

it('tres llamadas a la vez al mismo modelo empiezan a 0, 4000 y 8000 ms', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock);
  await Promise.all([pace('m'), pace('m'), pace('m')]);
  expect(clock.sleeps).toEqual([4000, 8000]);
});

it('el intervalo se puede cambiar', async () => {
  const clock = recordingClock();
  const pace = createPacer(clock, 1000);
  await pace('m');
  await pace('m');
  expect(clock.sleeps).toEqual([1000]);
});
