import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

/*
 * The string catalogs of the iOS app (ios/Tiza/Tiza/Resources/*.xcstrings): every key has English and Spanish, the
 * two use the same placeholders, a key that also exists in the web (web/src/i18n/strings.ts) has the web's text,
 * with the iOS placeholders (%@, %lld) where the web has {var}, and every literal key of the app's Swift is there.
 */

const APP_SOURCES = new URL('../ios/Tiza/Tiza/', import.meta.url);
const RESOURCES = new URL('Resources/', APP_SOURCES);
const CATALOGS = ['Localizable.xcstrings', 'InfoPlist.xcstrings'];
const LANGS = ['en', 'es'];

/** A printf conversion as Foundation reads it (%@, %lld, %1$@…), without %%. */
const PLACEHOLDER = /%(?:\d+\$)?[-+ #0]*\d*(?:\.\d+)?(?:hh|h|ll|l|q|z|t|j)?[@dDiuUxXoOfFeEgGcCsSpaA]/g;
/** A web variable. */
const WEB_VAR = /\{\w+\}/g;

function loadCatalog(name) {
  return JSON.parse(readFileSync(new URL(name, RESOURCES), 'utf8'));
}

/** The placeholders of a text, in order; sorted when all of them carry a position (%1$@), which fixes their order. */
function placeholders(text) {
  const found = text.replaceAll('%%', '').match(PLACEHOLDER) ?? [];
  return found.length > 0 && found.every((p) => /^%\d+\$/.test(p)) ? [...found].sort() : found;
}

/** The text with every placeholder (iOS or web) as `{}`, to compare the two platforms. */
function shape(text, pattern) {
  return text.replace(pattern, '{}');
}

function unit(entry, lang) {
  return entry.localizations?.[lang]?.stringUnit;
}

for (const name of CATALOGS) {
  test(`${name}: every key has English and Spanish with the same placeholders`, () => {
    const catalog = loadCatalog(name);
    assert.equal(catalog.sourceLanguage, 'en');
    const keys = Object.keys(catalog.strings);
    assert.ok(keys.length > 0, 'the catalog has no keys');
    for (const key of keys) {
      const entry = catalog.strings[key];
      for (const lang of LANGS) {
        const u = unit(entry, lang);
        assert.ok(u, `${key}: no ${lang} text`);
        assert.equal(u.state, 'translated', `${key}: ${lang} is not marked translated`);
        assert.ok(typeof u.value === 'string' && u.value.trim() !== '', `${key}: ${lang} text is empty`);
        assert.doesNotMatch(u.value, WEB_VAR, `${key}: ${lang} has a web variable; iOS uses %@ or %lld`);
      }
      assert.deepEqual(placeholders(unit(entry, 'es').value), placeholders(unit(entry, 'en').value), `${key}: placeholders differ`);
    }
  });
}

test('Localizable.xcstrings: every literal key the app looks up with tr("…") exists', () => {
  const catalog = loadCatalog('Localizable.xcstrings');
  const sources = readdirSync(APP_SOURCES, { recursive: true }).filter((f) => f.endsWith('.swift'));
  assert.ok(sources.length > 0, 'no Swift sources');
  for (const file of sources) {
    const text = readFileSync(new URL(file, APP_SOURCES), 'utf8');
    // A key built with \(…) does not match: those are not checked here.
    for (const [, key] of text.matchAll(/\btr\("([^"\\]+)"/g)) {
      assert.ok(Object.hasOwn(catalog.strings, key), `${file}: no key ${key}`);
    }
  }
});

test('Localizable.xcstrings: a key that exists in the web has the web text in both languages', async () => {
  const { EN, ES } = await import(new URL('../web/src/i18n/strings.ts', import.meta.url).href);
  const web = { en: EN, es: ES };
  const catalog = loadCatalog('Localizable.xcstrings');
  let shared = 0;
  for (const [key, entry] of Object.entries(catalog.strings)) {
    if (!Object.hasOwn(EN, key)) continue;
    shared++;
    for (const lang of LANGS) {
      assert.equal(shape(unit(entry, lang).value, PLACEHOLDER), shape(web[lang][key], WEB_VAR), `${key}: ${lang} differs from the web`);
    }
  }
  assert.ok(shared > 0, 'no key is shared with the web');
});
