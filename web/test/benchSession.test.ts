// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { summarizeRun } from '@tiza/shared';
import type { ModelClient } from '../src/ai/modelClient';
import { CLOUD_MODELS } from '../src/ai/runTask';
import { loadProgress, progressKey, runSaved, type SavedRunRecord } from '../src/lab/benchSession';
import type { BenchSlip } from '../src/lab/runBench';

const EQUIVALENCE = { acceptEquivalentFractions: false };
const blob = new Blob(['x']);
const slip = (sheet: string): BenchSlip => ({
  sheet,
  index: 1,
  boxes: [{ id: 'N1-C1', expected: '7', type: 'integer' }],
  cropFlags: [false],
  toRead: { language: 'es', boxesView: blob, boxesViewReversed: blob, boxes: [{ n: 1, type: 'integer', image: blob }] },
});
// Cloud recipe: both views read "7".
const client: ModelClient = { initDeviceModel: async () => {}, generate: async () => ({ text: '{"answers":[{"box":1,"text":"7"}]}', source: 'IN_CLOUD' }) };
const fresh = (): SavedRunRecord => ({
  set: 'X',
  recipe: 'cloud',
  arbiter: false,
  models: { ...CLOUD_MODELS },
  equivalence: EQUIVALENCE,
  device: 'pc',
  startedAt: '2026-11-23T10:00:00.000Z',
  finishedAt: null,
  error: null,
  stopped: null,
  pauseS: 0,
  calls: 0,
  rows: [],
  summary: summarizeRun([], EQUIVALENCE),
  failures: [],
});
let downloads: string[] = [];

beforeEach(() => {
  localStorage.clear();
  downloads = [];
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
});
afterEach(() => vi.restoreAllMocks());

it('runSaved saves the progress slip by slip and at the end, and returns the record', async () => {
  const published: [number, boolean, boolean][] = [];
  const last = await runSaved({
    start: fresh(),
    resumed: false,
    slips: [slip('a.jpg'), slip('b.jpg')],
    getClient: async () => client,
    onRecord: (r, saved) => published.push([r.rows.length, r.finishedAt !== null, saved]),
    onProgress: () => {},
  });
  expect(published).toEqual([[0, false, true], [1, false, true], [2, false, true], [2, true, true]]);
  expect(last.rows.map((r) => [r.sheet, r.state.status])).toEqual([['a.jpg', 'accepted'], ['b.jpg', 'accepted']]);
  expect(last.calls).toBe(4);
  expect(loadProgress('X', 'cloud')).toEqual(JSON.parse(JSON.stringify(last)));
  expect(progressKey('X', 'cloud')).toBe('tiza.lab.bench.X.cloud');
  expect(downloads).toEqual([]);
});

it('runSaved continues a saved run: it skips its sheets and at the end downloads the merged record', async () => {
  const hooks = { getClient: async () => client, onRecord: () => {}, onProgress: () => {} };
  const first = await runSaved({ start: fresh(), resumed: false, slips: [slip('a.jpg')], ...hooks });
  const last = await runSaved({ start: first, resumed: true, slips: [slip('a.jpg'), slip('b.jpg')], ...hooks });
  expect(last.rows.map((r) => r.sheet)).toEqual(['a.jpg', 'b.jpg']);
  expect(last.calls).toBe(4);
  expect(downloads).toEqual(['X-cloud-2026-11-23-pc.json']);
});

it('a new run first downloads the saved progress with rows that it is about to overwrite; an exception stays in the record', async () => {
  const hooks = { onRecord: () => {}, onProgress: () => {} };
  await runSaved({ start: fresh(), resumed: false, slips: [slip('a.jpg')], getClient: async () => client, ...hooks });
  const last = await runSaved({
    start: { ...fresh(), startedAt: '2026-11-24T10:00:00.000Z' },
    resumed: false,
    slips: [slip('a.jpg')],
    getClient: async () => { throw new Error('no client'); },
    ...hooks,
  });
  expect(downloads).toEqual(['X-cloud-2026-11-23-pc.json']);
  expect(last).toMatchObject({ error: 'no client', rows: [], startedAt: '2026-11-24T10:00:00.000Z' });
  expect(last.finishedAt).not.toBeNull();
  expect(loadProgress('X', 'cloud')).toMatchObject({ error: 'no client' });
});
