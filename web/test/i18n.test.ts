import { describe, expect, it } from 'vitest';
import { EN, ES } from '../src/i18n/strings';

/** Los nombres de las variables `{var}` de un texto, sin repetir y ordenados. */
function vars(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

describe('textos de la interfaz', () => {
  it('EN y ES tienen las mismas claves', () => {
    expect(Object.keys(ES).sort()).toEqual(Object.keys(EN).sort());
  });

  it('ningún texto está vacío', () => {
    for (const [lang, strings] of Object.entries({ EN, ES })) {
      for (const [key, value] of Object.entries(strings)) {
        expect(value.trim(), `${lang}.${key}`).not.toBe('');
      }
    }
  });

  it('cada {var} de EN aparece en ES, y ES no usa otras', () => {
    for (const [key, en] of Object.entries(EN)) {
      expect(vars(ES[key as keyof typeof EN]), key).toEqual(vars(en));
    }
  });
});
