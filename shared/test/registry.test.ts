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
  expect(t).toContain('Box 1: The box contains a whole number');
  expect(t).toContain('Box 2: The box contains one capital letter');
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
