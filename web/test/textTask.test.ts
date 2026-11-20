import { expect, it, vi } from 'vitest';
import type { GenerateTicketInput } from '@tiza/shared';
import type { ModelCall, ModelClient, ModelResponse } from '../src/ai/modelClient';
import { runTextTask } from '../src/ai/textTask';

const input: GenerateTicketInput = { topic: 'fractions', grade: '5', language: 'en', questionCount: 4 };
const OK_JSON = '{"questions":[],"misconceptions":[],"errorMap":[]}';

/** Un cliente que responde según el modelo pedido: un texto, una fuente o una excepción. */
function clientBy(answers: Record<string, ModelResponse | Error>): ModelClient {
  return {
    initDeviceModel: async () => {},
    generate: vi.fn(async (call: ModelCall) => {
      const answer = answers[call.cloudModel ?? ''];
      if (answer === undefined) throw new Error(`modelo inesperado ${call.cloudModel}`);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
}

const cloudOk: ModelResponse = { text: OK_JSON, source: 'IN_CLOUD' };

it('si el primer modelo falla con model_error, llama al segundo, que responde', async () => {
  const c = clientBy({ a: new Error('Timeout has expired.'), b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: true, model: 'b', source: 'IN_CLOUD', tried: ['a', 'b'] });
  expect(vi.mocked(c.generate).mock.calls.map(([call]) => [call.route, call.cloudModel])).toEqual([
    ['cloud', 'a'],
    ['cloud', 'b'],
  ]);
});
it('bad_json también pasa al modelo siguiente', async () => {
  const c = clientBy({ a: { text: 'no es json', source: 'IN_CLOUD' }, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: true, model: 'b', tried: ['a', 'b'] });
});
it('un route_violation corta: no prueba el modelo siguiente', async () => {
  const c = clientBy({ a: { text: OK_JSON, source: 'ON_DEVICE' }, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: false, failure: 'route_violation', tried: ['a'] });
  expect(c.generate).toHaveBeenCalledTimes(1);
});
it('se detiene en el primer éxito', async () => {
  const c = clientBy({ a: cloudOk, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b'], []);
  expect(r).toMatchObject({ ok: true, model: 'a', tried: ['a'] });
  expect(c.generate).toHaveBeenCalledTimes(1);
});
it('si todos fallan, devuelve la última falla y lista todo lo probado, una vez cada uno', async () => {
  const c = clientBy({ a: new Error('500'), b: new Error('Timeout') });
  const r = await runTextTask(c, 'generate_ticket', input, ['a', 'b', 'a'], []);
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'Timeout', tried: ['a', 'b'] });
  expect(c.generate).toHaveBeenCalledTimes(2);
});
it('pasa forbiddenTexts a runTask: una privacy_violation corta sin llamar al cliente', async () => {
  const c = clientBy({ a: cloudOk, b: cloudOk });
  const r = await runTextTask(c, 'generate_ticket', { ...input, topic: 'Ava M. reviews fractions' }, ['a', 'b'], ['Ava M.']);
  expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', tried: ['a'] });
  expect(c.generate).not.toHaveBeenCalled();
});
it('sin modelos no llama al cliente y vuelve missing_cloud_model', async () => {
  const c = clientBy({});
  const r = await runTextTask(c, 'generate_ticket', input, [], []);
  expect(r).toMatchObject({ ok: false, failure: 'missing_cloud_model', ms: 0, tried: [] });
  expect(c.generate).not.toHaveBeenCalled();
});
