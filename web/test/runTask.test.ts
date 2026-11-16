import { expect, it, vi } from 'vitest';
import { TASKS } from '@tiza/shared';
import { runTask } from '../src/ai/runTask';
import type { ModelClient } from '../src/ai/modelClient';

const client = (text: string, source: 'ON_DEVICE' | 'IN_CLOUD'): ModelClient =>
  ({ initDeviceModel: async () => {}, generate: vi.fn(async () => ({ text, source })) });
const input = { type: 'integer', language: 'es' } as const;

it('devuelve el JSON con fuente, modelo y tiempo', async () => {
  const r = await runTask(client('{"text":"48"}', 'ON_DEVICE'), 'read_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: true, json: { text: '48' }, source: 'ON_DEVICE', model: 'gemini-nano' });
});
it('usa el modelo de nube indicado', async () => {
  const c = client('{"text":"48"}', 'IN_CLOUD');
  const r = await runTask(c, 'read_box', input, { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' });
  expect(r).toMatchObject({ ok: true, model: 'gemini-3.5-flash-lite' });
  expect(c.generate).toHaveBeenCalledWith(expect.objectContaining({ route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' }));
});
it('rechaza una respuesta que vino por otra ruta', async () => {
  const r = await runTask(client('{"text":"48"}', 'IN_CLOUD'), 'read_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('rechaza una respuesta sin fuente', async () => {
  const r = await runTask(client('{"text":"48"}', undefined as never), 'read_box', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('no llama al modelo si la ruta no está permitida', async () => {
  const c = client('{"text":"48"}', 'ON_DEVICE');
  const r = await runTask(c, 'arbitrate_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: false, failure: 'route_not_allowed' });
  expect(c.generate).not.toHaveBeenCalled();
});
it.each(['48', '', '{"text":', '"48"', 'null', '["48"]', '{}', '{"text":48}'])('marca JSON inválido: %s', async (text) => {
  const r = await runTask(client(text, 'ON_DEVICE'), 'read_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: false, failure: 'bad_json' });
});
it('convierte una excepción del modelo en model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => { throw new Error('QuotaExceeded'); } };
  const r = await runTask(c, 'read_box', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'QuotaExceeded' });
});
it('convierte una excepción que no es Error en model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => { throw 'offline'; } };
  const r = await runTask(c, 'read_box', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'offline' });
});
it.each(['read_box', 'arbitrate_box'] as const)('sin cloudModel, %s usa gemini-3.8-flash', async (taskId) => {
  const c = client('{"text":"48"}', 'IN_CLOUD');
  const r = await runTask(c, taskId, input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: true, model: 'gemini-3.8-flash' });
  expect(c.generate).toHaveBeenCalledWith(expect.objectContaining({ cloudModel: 'gemini-3.8-flash' }));
});
it('rechaza una respuesta de nube que vino del dispositivo', async () => {
  const r = await runTask(client('{"text":"48"}', 'ON_DEVICE'), 'read_box', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('pasa al cliente la imagen, el texto de sistema, el esquema y los idiomas de la tarea', async () => {
  const c = client('{"text":"48"}', 'ON_DEVICE');
  const image = new Blob(['x'], { type: 'image/png' });
  await runTask(c, 'read_box', input, { route: 'on_device', image });
  expect(c.generate).toHaveBeenCalledWith({
    route: 'on_device',
    cloudModel: 'gemini-3.8-flash',
    system: TASKS.read_box.system,
    userText: TASKS.read_box.userText(input),
    image,
    schema: TASKS.read_box.schema(input),
    inputLanguages: ['en', 'es'],
  });
});
it('una entrada que no corresponde a la tarea es model_error, sin llamar al modelo', async () => {
  const c = client('{"answers":[]}', 'IN_CLOUD');
  const r = await runTask(c, 'read_boxes_view', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'model_error' });
  expect(c.generate).not.toHaveBeenCalled();
});
it('un text que no es cadena es bad_json y no rechaza', async () => {
  const r = await runTask(client(48 as never, 'IN_CLOUD'), 'read_box', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'bad_json' });
});
it('un cliente que no devuelve respuesta es model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => undefined as never };
  const r = await runTask(c, 'read_box', input, { route: 'cloud' });
  expect(r).toMatchObject({ ok: false, failure: 'model_error' });
});
