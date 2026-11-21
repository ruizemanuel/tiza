import { describe, expect, it, vi } from 'vitest';
import { TASKS } from '@tiza/shared';
import type { ClassMessageInput, ReadBoxesViewInput, StudentNoteInput } from '@tiza/shared';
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
  // La ruta no la admite el tipo: se fuerza para ver que también se comprueba al correr.
  const r = await runTask(c, 'arbitrate_box', input, { route: 'on_device' } as never);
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

describe('prefer_on_device', () => {
  const message: ClassMessageInput = { language: 'es', topic: 'fracciones', submitted: 3, total: 4, groups: [{ label: 'Listos para avanzar', size: 2, mistake: false }] };
  const prefer = { route: 'prefer_on_device', cloudModel: 'gemini-3.5-flash-lite' } as const;
  const textJson = '{"text":"Familias: la clase avanzó."}';

  it('si responde la nube, el resultado es ok con IN_CLOUD y el modelo de nube', async () => {
    const r = await runTask(client(textJson, 'IN_CLOUD'), 'class_message', message, prefer);
    expect(r).toMatchObject({ ok: true, json: { text: 'Familias: la clase avanzó.' }, source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite' });
  });
  it('si responde el dispositivo, el resultado es ok con ON_DEVICE y Gemini Nano', async () => {
    const r = await runTask(client(textJson, 'ON_DEVICE'), 'class_message', message, prefer);
    expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE', model: 'gemini-nano' });
  });
  it('una respuesta sin fuente o con una desconocida es route_violation', async () => {
    for (const source of [undefined, 'elsewhere']) {
      const r = await runTask(client(textJson, source as never), 'class_message', message, prefer);
      expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
    }
  });
  it('pasa al cliente la ruta y el modelo de nube', async () => {
    const c = client(textJson, 'ON_DEVICE');
    await runTask(c, 'class_message', message, prefer);
    expect(c.generate).toHaveBeenCalledWith(expect.objectContaining({ route: 'prefer_on_device', cloudModel: 'gemini-3.5-flash-lite' }));
  });
  it('forbiddenTexts bloquea igual que en la nube, sin llamar al cliente', async () => {
    const c = client(textJson, 'ON_DEVICE');
    const r = await runTask(c, 'class_message', { ...message, groups: [{ label: 'Repaso de Ana', size: 1, mistake: false }] }, { ...prefer, forbiddenTexts: ['Ana'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'texto prohibido en input.groups[0].label', ms: 0 });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('sin modelo de nube es missing_cloud_model y no llama al cliente', async () => {
    const c = client(textJson, 'ON_DEVICE');
    const r = await runTask(c, 'class_message', message, { route: 'prefer_on_device', cloudModel: ' ' });
    expect(r).toMatchObject({ ok: false, failure: 'missing_cloud_model', ms: 0 });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('una tarea que no admite la ruta no llama al cliente: ni una lectura ni la nota de un alumno', async () => {
    const c = client('{"text":"48"}', 'ON_DEVICE');
    expect(await runTask(c, 'read_box', input, prefer as never)).toMatchObject({ ok: false, failure: 'route_not_allowed' });
    const note: StudentNoteInput = { language: 'es', studentName: 'Ava M.', facts: { correct: 1, total: 4, shown: [], repeated: [], overcome: [] } };
    expect(await runTask(c, 'student_note', note, prefer as never)).toMatchObject({ ok: false, failure: 'route_not_allowed' });
    expect(await runTask(c, 'student_note', note, cloud as never)).toMatchObject({ ok: false, failure: 'route_not_allowed' });
    expect(c.generate).not.toHaveBeenCalled();
  });
});

describe('student_note', () => {
  const note: StudentNoteInput = { language: 'es', studentName: 'Ava M.', facts: { correct: 3, total: 4, shown: ['Suma partes'], repeated: [], overcome: [] } };

  it('va por el dispositivo con el nombre del alumno, y una respuesta de la nube es route_violation', async () => {
    const c = client('{"text":"Ava avanzó."}', 'ON_DEVICE');
    const r = await runTask(c, 'student_note', note, { route: 'on_device', forbiddenTexts: ['Ava M.'] });
    expect(r).toMatchObject({ ok: true, json: { text: 'Ava avanzó.' }, source: 'ON_DEVICE' });
    expect(vi.mocked(c.generate).mock.calls[0][0]).toMatchObject({ route: 'on_device' });
    expect(vi.mocked(c.generate).mock.calls[0][0].userText).toContain('Ava M.');
    const leaked = await runTask(client('{"text":"Ava avanzó."}', 'IN_CLOUD'), 'student_note', note, { route: 'on_device' });
    expect(leaked).toMatchObject({ ok: false, failure: 'route_violation' });
  });
  it('una respuesta mal formada es bad_json y su detalle no la cita: lleva el nombre del alumno', async () => {
    const bracketed = JSON.stringify({ text: 'Ava M. sigue practicando con [repeated misconception, if any].' });
    for (const text of ['Ava M. avanzó', '{"note":"Ava M. avanzó"}', bracketed]) {
      const r = await runTask(client(text, 'ON_DEVICE'), 'student_note', note, { route: 'on_device' });
      expect(r).toMatchObject({ ok: false, failure: 'bad_json' });
      expect(r.ok ? '' : r.detail).not.toContain('Ava');
    }
  });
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
    const r = await runTask(c, 'generate_ticket', ticket, { route: 'on_device' } as never);
    expect(r).toMatchObject({ ok: false, failure: 'route_not_allowed' });
    expect(c.generate).not.toHaveBeenCalled();
  });
});
