import { expect, it } from 'vitest';
import { fillTemplate } from '../src/app/act/fillTemplate';

it('reemplaza {name} por el nombre', () => {
  expect(fillTemplate('{name} avanzó con las fracciones.', 'Ava M.')).toBe('Ava M. avanzó con las fracciones.');
});

it('reemplaza cada {name}', () => {
  expect(fillTemplate('Hola, {name}. Esta semana {name} practicó mucho.', 'Bruno')).toBe('Hola, Bruno. Esta semana Bruno practicó mucho.');
});

it('sin {name}, antepone el nombre y dos puntos', () => {
  expect(fillTemplate('La clase avanzó con las fracciones.', 'Ava M.')).toBe('Ava M.: La clase avanzó con las fracciones.');
});

it('un nombre con $ queda tal cual: no es un patrón de reemplazo', () => {
  expect(fillTemplate('{name} avanzó.', "A$&B $' $1")).toBe("A$&B $' $1 avanzó.");
});
