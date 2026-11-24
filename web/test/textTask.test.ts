import { describe, expect, it, vi } from 'vitest';
import type { ClassMessageInput, GenerateTicketInput } from '@tiza/shared';
import type { ModelCall, ModelClient, ModelResponse } from '../src/ai/modelClient';
import { runTextTask } from '../src/ai/textTask';

const input: GenerateTicketInput = { topic: 'fractions', grade: '5', language: 'en', questionCount: 4 };
const OK_JSON = '{"questions":[],"misconceptions":[],"errorMap":[]}';

/** A client that answers according to the requested model: a text, a source or an exception. */
function clientBy(answers: Record<string, ModelResponse | Error>): ModelClient {
  return {
    initDeviceModel: async () => {},
    generate: vi.fn(async (call: ModelCall) => {
      const answer = answers[call.cloudModel ?? ''];
      if (answer === undefined) throw new Error(`unexpected model ${call.cloudModel}`);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
}

const cloudOk: ModelResponse = { text: OK_JSON, source: 'IN_CLOUD' };

it('if the first model fails with model_error, it calls the second, which answers', async () => {
  const c = clientBy({ a: new Error('Timeout has expired.'), b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: true, model: 'b', source: 'IN_CLOUD', tried: ['a', 'b'] });
  expect(vi.mocked(c.generate).mock.calls.map(([call]) => [call.route, call.cloudModel])).toEqual([
    ['cloud', 'a'],
    ['cloud', 'b'],
  ]);
});
it('bad_json also moves on to the next model', async () => {
  const c = clientBy({ a: { text: 'not json', source: 'IN_CLOUD' }, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: true, model: 'b', tried: ['a', 'b'] });
});
it('a route_violation cuts: it does not try the next model', async () => {
  const c = clientBy({ a: { text: OK_JSON, source: 'ON_DEVICE' }, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: false, failure: 'route_violation', tried: ['a'] });
  expect(c.generate).toHaveBeenCalledTimes(1);
});
it('it stops at the first success', async () => {
  const c = clientBy({ a: cloudOk, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: true, model: 'a', tried: ['a'] });
  expect(c.generate).toHaveBeenCalledTimes(1);
});
it('if all fail, it returns the last failure and lists everything tried, once each', async () => {
  const c = clientBy({ a: new Error('500'), b: new Error('Timeout') });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b', 'a'], []);
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'Timeout', tried: ['a', 'b'] });
  expect(c.generate).toHaveBeenCalledTimes(2);
});
it('passes forbiddenTexts to runTask: a privacy_violation cuts without calling the client', async () => {
  const c = clientBy({ a: cloudOk, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', { ...input, topic: 'Ava M. reviews fractions' }, ['a', 'b'], ['Ava M.']);
  expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', tried: ['a'] });
  expect(c.generate).not.toHaveBeenCalled();
});
it('without models it does not call the client and returns missing_cloud_model', async () => {
  const c = clientBy({});
  const r = await runTextTask(c, 'generate_ticket', input, [], []);
  expect(r).toMatchObject({ ok: false, failure: 'missing_cloud_model', ms: 0, tried: [] });
  expect(c.generate).not.toHaveBeenCalled();
});

describe('prefer_on_device', () => {
  const message: ClassMessageInput = { language: 'en', topic: 'fractions', submitted: 3, total: 4, groups: [{ label: 'Ready to move on', size: 2, mistake: false }] };
  const TEXT = '{"text":"Dear families"}';

  it('asks for each model through prefer_on_device and accepts a response from the device', async () => {
    const c = clientBy({ a: { text: TEXT, source: 'ON_DEVICE' } });
    const r = await runTextTask(c, 'class_message', message, ['a', 'b'], [], 'prefer_on_device');
    expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE', model: 'gemini-nano', tried: ['a'] });
    expect(vi.mocked(c.generate).mock.calls.map(([call]) => [call.route, call.cloudModel])).toEqual([['prefer_on_device', 'a']]);
  });
  it('if the cloud fails with the first model, it tries the next', async () => {
    const c = clientBy({ a: new Error('404 model not found'), b: { text: TEXT, source: 'IN_CLOUD' } });
    const r = await runTextTask(c, 'class_message', message, ['a', 'b'], [], 'prefer_on_device');
    expect(r).toMatchObject({ ok: true, source: 'IN_CLOUD', model: 'b', tried: ['a', 'b'] });
  });
  it('an expired Gemini Nano deadline cuts: the next model would also go to the hung device and wait another 120 s', async () => {
    const c = clientBy({ a: new Error('on-device call timed out after 120 s'), b: { text: TEXT, source: 'ON_DEVICE' } });
    const r = await runTextTask(c, 'class_message', message, ['a', 'b'], [], 'prefer_on_device');
    expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'on-device call timed out after 120 s', tried: ['a'] });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('passes forbiddenTexts: a name in the input cuts without calling the client', async () => {
    const c = clientBy({ a: { text: TEXT, source: 'ON_DEVICE' } });
    const named = { ...message, topic: 'Ava M. and fractions' };
    const r = await runTextTask(c, 'class_message', named, ['a'], ['Ava M.'], 'prefer_on_device');
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation' });
    expect(c.generate).not.toHaveBeenCalled();
  });
});
