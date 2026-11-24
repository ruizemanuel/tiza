import { expect, it } from 'vitest';
import { fillTemplate } from '../src/app/act/fillTemplate';

it('replaces {name} with the name', () => {
  expect(fillTemplate('{name} avanzó con las fracciones.', 'Ava M.')).toBe('Ava M. avanzó con las fracciones.');
});

it('replaces every {name}', () => {
  expect(fillTemplate('Hola, {name}. Esta semana {name} practicó mucho.', 'Bruno')).toBe('Hola, Bruno. Esta semana Bruno practicó mucho.');
});

it('without {name}, it prepends the name and a colon', () => {
  expect(fillTemplate('La clase avanzó con las fracciones.', 'Ava M.')).toBe('Ava M.: La clase avanzó con las fracciones.');
});

it('a name with $ stays as is: it is not a replacement pattern', () => {
  expect(fillTemplate('{name} avanzó.', "A$&B $' $1")).toBe("A$&B $' $1 avanzó.");
});
