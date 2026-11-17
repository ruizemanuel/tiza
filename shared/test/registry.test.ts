import { expect, it } from 'vitest';
import { RouteNotAllowedError, TASKS, assertRouteAllowed } from '../src/index';

it('la pista de tipo aparece y no quedan marcadores sin reemplazar', () => {
  const t = TASKS.read_box.userText({ type: 'fraction', language: 'es' });
  expect(t).toContain('numerator/denominator');
  expect(t).not.toMatch(/[{}]/);
  expect(TASKS.read_box.userText({ type: 'word', language: 'es' })).toContain('Spanish');
});
it('la vista de casilleros numera de izquierda a derecha', () => {
  const t = TASKS.read_boxes_view.userText({ language: 'es', boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'choice' }] });
  expect(t).toContain('2 answer boxes');
  expect(t).toContain('Box 1 is the leftmost. Number the boxes from 1 to 2.');
  expect(t).toContain('Box 1: The box contains a whole number');
  expect(t).toContain('Box 2: The box contains one capital letter');
});
it('el esquema de la vista solo admite los casilleros 1..n', () => {
  const boxes = [{ n: 1, type: 'integer' as const }, { n: 2, type: 'integer' as const }, { n: 3, type: 'word' as const }];
  expect(JSON.stringify(TASKS.read_boxes_view.schema({ language: 'es', boxes }))).toContain('"enum":[1,2,3]');
});
it('choice restringe el esquema', () => {
  expect(JSON.stringify(TASKS.read_box.schema({ type: 'choice', language: 'es' }))).toContain('"enum":["A","B","C","D",""]');
});
it('ninguna tarea de lectura es individual y el árbitro solo va a la nube', () => {
  expect(Object.values(TASKS).every((t) => t.privacy === 'imagen_anonima')).toBe(true);
  expect(() => assertRouteAllowed(TASKS.arbitrate_box, 'on_device')).toThrow(RouteNotAllowedError);
});
it('una tarea individual nunca va a la nube', () => {
  expect(() => assertRouteAllowed({ privacy: 'individual', allowedRoutes: ['on_device', 'cloud'] }, 'cloud')).toThrow(RouteNotAllowedError);
});
it.each([{}, { text: null }, { text: 48 }, { answer: '48' }])('read_box y arbitrate_box rechazan la forma %j', (json) => {
  expect(TASKS.read_box.parseOutput(json)).toBeNull();
  expect(TASKS.arbitrate_box.parseOutput(json)).toBeNull();
});
it('read_box y arbitrate_box aceptan text cadena, con claves de más', () => {
  const json = { text: '48', note: 'x' };
  expect(TASKS.read_box.parseOutput(json)).toBe(json);
  expect(TASKS.arbitrate_box.parseOutput(json)).toBe(json);
});
it.each([{ answers: 'x' }, { answers: [{ box: 1, text: 8 }] }, { answers: [{ box: 1.5, text: '7' }] }, { answers: [null] }, {}])(
  'read_boxes_view rechaza la forma %j',
  (json) => {
    expect(TASKS.read_boxes_view.parseOutput(json)).toBeNull();
  },
);
it.each([{ answers: [] }, { answers: [{ box: 1, text: '7' }] }])('read_boxes_view acepta la forma %j', (json) => {
  expect(TASKS.read_boxes_view.parseOutput(json)).toBe(json);
});
