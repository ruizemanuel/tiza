import { describe, expect, it } from 'vitest';
import { EN, ES } from '../src/i18n/strings';

/** The names of the `{var}` variables of a text, without repeats and sorted. */
function vars(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

describe('interface texts', () => {
  it('EN and ES have the same keys', () => {
    expect(Object.keys(ES).sort()).toEqual(Object.keys(EN).sort());
  });

  it('no text is empty', () => {
    for (const [lang, strings] of Object.entries({ EN, ES })) {
      for (const [key, value] of Object.entries(strings)) {
        expect(value.trim(), `${lang}.${key}`).not.toBe('');
      }
    }
  });

  it('each {var} of EN appears in ES, and ES uses no others', () => {
    for (const [key, en] of Object.entries(EN)) {
      expect(vars(ES[key as keyof typeof EN]), key).toEqual(vars(en));
    }
  });
});
