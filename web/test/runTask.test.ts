import { describe, expect, it, vi } from 'vitest';
import { TASKS } from '@tiza/shared';
import type { ReadBoxesViewInput } from '@tiza/shared';
import { runTask } from '../src/ai/runTask';
import type { ModelClient } from '../src/ai/modelClient';

const client = (text: string, source: 'ON_DEVICE' | 'IN_CLOUD'): ModelClient =>
  ({ initDeviceModel: async () => {}, generate: vi.fn(async () => ({ text, source })) });
const input = { type: 'integer', language: 'es' } as const;
const cloud = { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' } as const;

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
  const r = await runTask(client('{"text":"48"}', undefined as never), 'read_box', input, cloud);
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
  const r = await runTask(c, 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'QuotaExceeded' });
});
it('convierte una excepción que no es Error en model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => { throw 'offline'; } };
  const r = await runTask(c, 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'offline' });
});
it.each([
  ['read_box', undefined],
  ['arbitrate_box', undefined],
  ['read_box', ''],
  ['arbitrate_box', '  '],
] as const)('una llamada de nube sin modelo (%s, %j) es missing_cloud_model y no llama al modelo', async (taskId, cloudModel) => {
  const c = client('{"text":"48"}', 'IN_CLOUD');
  const r = await runTask(c, taskId, input, { route: 'cloud', cloudModel } as never);
  expect(r).toMatchObject({ ok: false, failure: 'missing_cloud_model', ms: 0 });
  expect(c.generate).not.toHaveBeenCalled();
});
it('rechaza una respuesta de nube que vino del dispositivo', async () => {
  const r = await runTask(client('{"text":"48"}', 'ON_DEVICE'), 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('pasa al cliente la imagen, el texto de sistema, el esquema y los idiomas de la tarea', async () => {
  const c = client('{"text":"48"}', 'ON_DEVICE');
  const image = new Blob(['x'], { type: 'image/png' });
  await runTask(c, 'read_box', input, { route: 'on_device', image });
  expect(c.generate).toHaveBeenCalledWith({
    route: 'on_device',
    system: TASKS.read_box.system,
    userText: TASKS.read_box.userText(input),
    image,
    schema: TASKS.read_box.schema(input),
    inputLanguages: ['en', 'es'],
  });
  // Una llamada local no lleva modelo de nube.
  expect(vi.mocked(c.generate).mock.calls[0][0]).not.toHaveProperty('cloudModel');
});
it('una entrada que no corresponde a la tarea es model_error, sin llamar al modelo', async () => {
  const c = client('{"answers":[]}', 'IN_CLOUD');
  const r = await runTask(c, 'read_boxes_view', input as never, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error' });
  expect(c.generate).not.toHaveBeenCalled();
});
it('un text que no es cadena es bad_json y no rechaza', async () => {
  const r = await runTask(client(48 as never, 'IN_CLOUD'), 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'bad_json' });
});
it('un cliente que no devuelve respuesta es model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => undefined as never };
  const r = await runTask(c, 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error' });
});

describe('forbiddenTexts', () => {
  const ticket = { topic: 'Repaso de Sofía', grade: '5', language: 'es', questionCount: 5 } as const;
  const ticketJson = '{"questions":[],"misconceptions":[],"errorMap":[]}';

  it('una entrada de nube que contiene el texto, sin distinguir mayúsculas, no llama al cliente', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'repaso de sofía' }, { ...cloud, forbiddenTexts: ['Sofía'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', ms: 0 });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('detail nombra el campo que coincidió y nunca el texto', async () => {
    const r = await runTask(client(ticketJson, 'IN_CLOUD'), 'generate_ticket', ticket, { ...cloud, forbiddenTexts: ['SOFÍA'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'texto prohibido en input.topic' });
    expect(r.ok ? '' : r.detail.toLowerCase()).not.toContain('sofía');
  });
  it('no mira el texto fijo de las instrucciones: un nombre de una palabra con un tema limpio sale', async () => {
    // "Ana" está dentro de "explanation", "Ron" de "wrong", "Lin" de "line", "Nat" de "natural": todo en el texto fijo.
    const c = client(ticketJson, 'IN_CLOUD');
    const names = ['Ana', 'Ron', 'Lin', 'Nat', 'Number of questions'];
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'fracciones equivalentes' }, { ...cloud, forbiddenTexts: names });
    expect(r).toMatchObject({ ok: true });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('un nombre como palabra entera en el tema se bloquea', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'Repaso de Ana' }, { ...cloud, forbiddenTexts: ['Ana'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'texto prohibido en input.topic' });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('solo palabras enteras: ninguna letra ni cifra pegada antes o después', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    for (const topic of ['banana', 'available', 'Anaís', 'Ana2', '2Ana', 'Avan']) {
      const r = await runTask(c, 'generate_ticket', { ...ticket, topic }, { ...cloud, forbiddenTexts: ['Ana', 'Ava'] });
      expect(r, topic).toMatchObject({ ok: true });
    }
    for (const topic of ['Ana', '(Ana)', 'ana, Ben y Ava.', 'Ejercicios: ANA']) {
      const r = await runTask(c, 'generate_ticket', { ...ticket, topic }, { ...cloud, forbiddenTexts: ['Ana', 'Ava'] });
      expect(r, topic).toMatchObject({ ok: false, failure: 'privacy_violation' });
    }
  });
  it('un nombre con caracteres especiales de expresiones regulares no lanza ni coincide de más', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const forbiddenTexts = ['Ana (B)', 'A.*', 'a+b', '[x]', 'Ben\\'];
    const clean = await runTask(c, 'generate_ticket', { ...ticket, topic: 'Análisis de Ana B, aab y x' }, { ...cloud, forbiddenTexts });
    expect(clean).toMatchObject({ ok: true });
    const named = await runTask(c, 'generate_ticket', { ...ticket, topic: 'Repaso de ana (b)' }, { ...cloud, forbiddenTexts });
    expect(named).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'texto prohibido en input.topic' });
  });
  it('mira cada texto de la entrada, también anidado, y nombra ese campo', async () => {
    const c = client('{"answers":[]}', 'IN_CLOUD');
    const view: ReadBoxesViewInput = { language: 'es', boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'word' }] };
    const r = await runTask(c, 'read_boxes_view', view, { ...cloud, forbiddenTexts: ['Word'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'texto prohibido en input.boxes[1].type' });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('un nombre en el grado nombra el grado', async () => {
    const r = await runTask(client(ticketJson, 'IN_CLOUD'), 'generate_ticket', { ...ticket, grade: '5.º de Ava M.' }, { ...cloud, forbiddenTexts: ['Ava M.'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'texto prohibido en input.grade' });
  });
  it('la ruta on_device no se bloquea', async () => {
    const c = client('{"text":"48"}', 'ON_DEVICE');
    const r = await runTask(c, 'read_box', input, { route: 'on_device', forbiddenTexts: ['integer'] });
    expect(r).toMatchObject({ ok: true });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('los textos de menos de 3 caracteres se ignoran, también con espacios alrededor', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', ticket, { ...cloud, forbiddenTexts: ['So', ' de ', '', '5'] });
    expect(r).toMatchObject({ ok: true, model: 'gemini-3.5-flash-lite' });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('un nombre completo no coincide con una palabra que solo contiene su primera parte', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'available benefit' }, { ...cloud, forbiddenTexts: ['Ava M.', 'Ben T.'] });
    expect(r).toMatchObject({ ok: true });
  });
  it('sin forbiddenTexts la llamada sale', async () => {
    const r = await runTask(client(ticketJson, 'IN_CLOUD'), 'generate_ticket', ticket, cloud);
    expect(r).toMatchObject({ ok: true, json: { questions: [], misconceptions: [], errorMap: [] }, source: 'IN_CLOUD' });
  });
  it('generate_ticket no va por el dispositivo', async () => {
    const c = client(ticketJson, 'ON_DEVICE');
    const r = await runTask(c, 'generate_ticket', ticket, { route: 'on_device' });
    expect(r).toMatchObject({ ok: false, failure: 'route_not_allowed' });
    expect(c.generate).not.toHaveBeenCalled();
  });
});
