import { describe, expect, it, vi } from 'vitest';
import { TASKS } from '@tiza/shared';
import type { ClassMessageInput, ReadBoxesViewInput, StudentNoteInput } from '@tiza/shared';
import { runTask } from '../src/ai/runTask';
import type { ModelClient } from '../src/ai/modelClient';

const client = (text: string, source: 'ON_DEVICE' | 'IN_CLOUD'): ModelClient =>
  ({ initDeviceModel: async () => {}, generate: vi.fn(async () => ({ text, source })) });
const input = { type: 'integer', language: 'es' } as const;
const cloud = { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' } as const;

it('returns the JSON with source, model and time', async () => {
  const r = await runTask(client('{"text":"48"}', 'ON_DEVICE'), 'read_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: true, json: { text: '48' }, source: 'ON_DEVICE', model: 'gemini-nano' });
});
it('uses the given cloud model', async () => {
  const c = client('{"text":"48"}', 'IN_CLOUD');
  const r = await runTask(c, 'read_box', input, { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' });
  expect(r).toMatchObject({ ok: true, model: 'gemini-3.5-flash-lite' });
  expect(c.generate).toHaveBeenCalledWith(expect.objectContaining({ route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' }));
});
it('rejects a response that came through another route', async () => {
  const r = await runTask(client('{"text":"48"}', 'IN_CLOUD'), 'read_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('rejects a response without a source', async () => {
  const r = await runTask(client('{"text":"48"}', undefined as never), 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('does not call the model if the route is not allowed', async () => {
  const c = client('{"text":"48"}', 'ON_DEVICE');
  // The type does not accept the route: it is forced to see that it is also checked at run time.
  const r = await runTask(c, 'arbitrate_box', input, { route: 'on_device' } as never);
  expect(r).toMatchObject({ ok: false, failure: 'route_not_allowed' });
  expect(c.generate).not.toHaveBeenCalled();
});
it.each(['48', '', '{"text":', '"48"', 'null', '["48"]', '{}', '{"text":48}'])('flags invalid JSON: %s', async (text) => {
  const r = await runTask(client(text, 'ON_DEVICE'), 'read_box', input, { route: 'on_device' });
  expect(r).toMatchObject({ ok: false, failure: 'bad_json' });
});
it('turns an exception of the model into model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => { throw new Error('QuotaExceeded'); } };
  const r = await runTask(c, 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'QuotaExceeded' });
});
it('turns an exception that is not an Error into model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => { throw 'offline'; } };
  const r = await runTask(c, 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: 'offline' });
});
it.each([
  ['read_box', undefined],
  ['arbitrate_box', undefined],
  ['read_box', ''],
  ['arbitrate_box', '  '],
] as const)('a cloud call without a model (%s, %j) is missing_cloud_model and does not call the model', async (taskId, cloudModel) => {
  const c = client('{"text":"48"}', 'IN_CLOUD');
  const r = await runTask(c, taskId, input, { route: 'cloud', cloudModel } as never);
  expect(r).toMatchObject({ ok: false, failure: 'missing_cloud_model', ms: 0 });
  expect(c.generate).not.toHaveBeenCalled();
});
it('rejects a cloud response that came from the device', async () => {
  const r = await runTask(client('{"text":"48"}', 'ON_DEVICE'), 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
});
it('passes to the client the image, the system text, the schema and the languages of the task', async () => {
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
  // A local call carries no cloud model.
  expect(vi.mocked(c.generate).mock.calls[0][0]).not.toHaveProperty('cloudModel');
});
it('an input that does not match the task is model_error, without calling the model', async () => {
  const c = client('{"answers":[]}', 'IN_CLOUD');
  const r = await runTask(c, 'read_boxes_view', input as never, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error' });
  expect(c.generate).not.toHaveBeenCalled();
});
it('a text that is not a string is bad_json and does not reject', async () => {
  const r = await runTask(client(48 as never, 'IN_CLOUD'), 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'bad_json' });
});
it('a client that returns no response is model_error', async () => {
  const c: ModelClient = { initDeviceModel: async () => {}, generate: async () => undefined as never };
  const r = await runTask(c, 'read_box', input, cloud);
  expect(r).toMatchObject({ ok: false, failure: 'model_error' });
});

describe('prefer_on_device', () => {
  const message: ClassMessageInput = { language: 'es', topic: 'fracciones', submitted: 3, total: 4, groups: [{ label: 'Listos para avanzar', size: 2, mistake: false }] };
  const prefer = { route: 'prefer_on_device', cloudModel: 'gemini-3.5-flash-lite' } as const;
  const textJson = '{"text":"Familias: la clase avanzó."}';

  it('if the cloud responds, the result is ok with IN_CLOUD and the cloud model', async () => {
    const r = await runTask(client(textJson, 'IN_CLOUD'), 'class_message', message, prefer);
    expect(r).toMatchObject({ ok: true, json: { text: 'Familias: la clase avanzó.' }, source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite' });
  });
  it('if the device responds, the result is ok with ON_DEVICE and Gemini Nano', async () => {
    const r = await runTask(client(textJson, 'ON_DEVICE'), 'class_message', message, prefer);
    expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE', model: 'gemini-nano' });
  });
  it('a response without a source or with an unknown one is route_violation', async () => {
    for (const source of [undefined, 'elsewhere']) {
      const r = await runTask(client(textJson, source as never), 'class_message', message, prefer);
      expect(r).toMatchObject({ ok: false, failure: 'route_violation' });
    }
  });
  it('passes the route and the cloud model to the client', async () => {
    const c = client(textJson, 'ON_DEVICE');
    await runTask(c, 'class_message', message, prefer);
    expect(c.generate).toHaveBeenCalledWith(expect.objectContaining({ route: 'prefer_on_device', cloudModel: 'gemini-3.5-flash-lite' }));
  });
  it('forbiddenTexts blocks the same as in the cloud, without calling the client', async () => {
    const c = client(textJson, 'ON_DEVICE');
    const r = await runTask(c, 'class_message', { ...message, groups: [{ label: 'Repaso de Ana', size: 1, mistake: false }] }, { ...prefer, forbiddenTexts: ['Ana'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.groups[0].label', ms: 0 });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('without a cloud model it is missing_cloud_model and does not call the client', async () => {
    const c = client(textJson, 'ON_DEVICE');
    const r = await runTask(c, 'class_message', message, { route: 'prefer_on_device', cloudModel: ' ' });
    expect(r).toMatchObject({ ok: false, failure: 'missing_cloud_model', ms: 0 });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('a task that does not accept the route does not call the client: neither a reading nor a student note', async () => {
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

  it('it goes through the device with the student name, and a cloud response is route_violation', async () => {
    const c = client('{"text":"Ava avanzó."}', 'ON_DEVICE');
    const r = await runTask(c, 'student_note', note, { route: 'on_device', forbiddenTexts: ['Ava M.'] });
    expect(r).toMatchObject({ ok: true, json: { text: 'Ava avanzó.' }, source: 'ON_DEVICE' });
    expect(vi.mocked(c.generate).mock.calls[0][0]).toMatchObject({ route: 'on_device' });
    expect(vi.mocked(c.generate).mock.calls[0][0].userText).toContain('Ava M.');
    const leaked = await runTask(client('{"text":"Ava avanzó."}', 'IN_CLOUD'), 'student_note', note, { route: 'on_device' });
    expect(leaked).toMatchObject({ ok: false, failure: 'route_violation' });
  });
  it('a malformed response is bad_json and its detail does not quote it: it carries the student name', async () => {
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

  it('a cloud input that contains the text, regardless of case, does not call the client', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'repaso de sofía' }, { ...cloud, forbiddenTexts: ['Sofía'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', ms: 0 });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('detail names the field that matched and never the text', async () => {
    const r = await runTask(client(ticketJson, 'IN_CLOUD'), 'generate_ticket', ticket, { ...cloud, forbiddenTexts: ['SOFÍA'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.topic' });
    expect(r.ok ? '' : r.detail.toLowerCase()).not.toContain('sofía');
  });
  it('does not look at the fixed text of the instructions: a one-word name with a clean topic goes out', async () => {
    // "Ana" is inside "explanation", "Ron" inside "wrong", "Lin" inside "line", "Nat" inside "natural": all in the
    // fixed text.
    const c = client(ticketJson, 'IN_CLOUD');
    const names = ['Ana', 'Ron', 'Lin', 'Nat', 'Number of questions'];
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'fracciones equivalentes' }, { ...cloud, forbiddenTexts: names });
    expect(r).toMatchObject({ ok: true });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('a name as a whole word in the topic is blocked', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'Repaso de Ana' }, { ...cloud, forbiddenTexts: ['Ana'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.topic' });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('whole words only: no letter or digit attached before or after', async () => {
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
  it('a name with regular-expression special characters neither throws nor matches too much', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const forbiddenTexts = ['Ana (B)', 'A.*', 'a+b', '[x]', 'Ben\\'];
    const clean = await runTask(c, 'generate_ticket', { ...ticket, topic: 'Análisis de Ana B, aab y x' }, { ...cloud, forbiddenTexts });
    expect(clean).toMatchObject({ ok: true });
    const named = await runTask(c, 'generate_ticket', { ...ticket, topic: 'Repaso de ana (b)' }, { ...cloud, forbiddenTexts });
    expect(named).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.topic' });
  });
  it('looks at every text of the input, also nested, and names that field', async () => {
    const c = client('{"answers":[]}', 'IN_CLOUD');
    const view: ReadBoxesViewInput = { language: 'es', boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'word' }] };
    const r = await runTask(c, 'read_boxes_view', view, { ...cloud, forbiddenTexts: ['Word'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.boxes[1].type' });
    expect(c.generate).not.toHaveBeenCalled();
  });
  it('a name in the grade names the grade', async () => {
    const r = await runTask(client(ticketJson, 'IN_CLOUD'), 'generate_ticket', { ...ticket, grade: '5.º de Ava M.' }, { ...cloud, forbiddenTexts: ['Ava M.'] });
    expect(r).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.grade' });
  });
  it('the on_device route is not blocked', async () => {
    const c = client('{"text":"48"}', 'ON_DEVICE');
    const r = await runTask(c, 'read_box', input, { route: 'on_device', forbiddenTexts: ['integer'] });
    expect(r).toMatchObject({ ok: true });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('texts shorter than 3 characters are ignored, also with spaces around them', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', ticket, { ...cloud, forbiddenTexts: ['So', ' de ', '', '5'] });
    expect(r).toMatchObject({ ok: true, model: 'gemini-3.5-flash-lite' });
    expect(c.generate).toHaveBeenCalledTimes(1);
  });
  it('a full name does not match a word that only contains its first part', async () => {
    const c = client(ticketJson, 'IN_CLOUD');
    const r = await runTask(c, 'generate_ticket', { ...ticket, topic: 'available benefit' }, { ...cloud, forbiddenTexts: ['Ava M.', 'Ben T.'] });
    expect(r).toMatchObject({ ok: true });
  });
  it('without forbiddenTexts the call goes out', async () => {
    const r = await runTask(client(ticketJson, 'IN_CLOUD'), 'generate_ticket', ticket, cloud);
    expect(r).toMatchObject({ ok: true, json: { questions: [], misconceptions: [], errorMap: [] }, source: 'IN_CLOUD' });
  });
  it('generate_ticket does not go through the device', async () => {
    const c = client(ticketJson, 'ON_DEVICE');
    const r = await runTask(c, 'generate_ticket', ticket, { route: 'on_device' } as never);
    expect(r).toMatchObject({ ok: false, failure: 'route_not_allowed' });
    expect(c.generate).not.toHaveBeenCalled();
  });
});
