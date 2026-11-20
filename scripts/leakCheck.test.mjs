import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEBUG_TOKEN_ASSIGNMENT, findLeaks, readEnvValue } from './leakCheck.mjs';

/** Una carpeta temporal con estos archivos (ruta relativa → contenido); se borra al terminar la prueba. */
function tempDir(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'tiza-leak-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

test('finds the debug token assignment but not the App Check SDK check of the same name', (t) => {
  const dir = tempDir(t, {
    'assignment.js': 'self.FIREBASE_APPCHECK_DEBUG_TOKEN = "x";',
    'sdk.js': 'if(typeof t.FIREBASE_APPCHECK_DEBUG_TOKEN!="undefined"){}',
    'clean.js': 'console.log("hola");',
  });
  assert.deepEqual(findLeaks(dir, [DEBUG_TOKEN_ASSIGNMENT]), [{ file: 'assignment.js', needle: DEBUG_TOKEN_ASSIGNMENT }]);
});

test('the assignment needle catches the minified assignment and skips every comparison', (t) => {
  const dir = tempDir(t, {
    'minified.js': 'self.FIREBASE_APPCHECK_DEBUG_TOKEN="x"||!0',
    'sdk.js': 'typeof t.FIREBASE_APPCHECK_DEBUG_TOKEN!=`string`&&t.FIREBASE_APPCHECK_DEBUG_TOKEN!==!0;' +
      'typeof t.FIREBASE_APPCHECK_DEBUG_TOKEN==`string`;t.FIREBASE_APPCHECK_DEBUG_TOKEN === true',
  });
  assert.deepEqual(findLeaks(dir, [DEBUG_TOKEN_ASSIGNMENT]), [{ file: 'minified.js', needle: DEBUG_TOKEN_ASSIGNMENT }]);
});

test('finds a plain string in nested folders and in binary files, with paths relative to the folder', (t) => {
  const binary = Buffer.concat([Buffer.from([0x89, 0x50, 0xff, 0xfe, 0xc3]), Buffer.from('tok-123'), Buffer.from([0x00, 0xe2])]);
  const dir = tempDir(t, {
    'index.html': '<!doctype html><title>Tiza</title>',
    'assets/chunk.js': 'const a="tok-123";',
    'assets/deep/image.png': binary,
  });
  assert.deepEqual(findLeaks(dir, ['tok-123']), [
    { file: 'assets/chunk.js', needle: 'tok-123' },
    { file: 'assets/deep/image.png', needle: 'tok-123' },
  ]);
});

test('reports each needle a file contains once, in the order of the needles', (t) => {
  const dir = tempDir(t, { 'a.js': 'fetch("/__private/");fetch("/__private/x");const s="sheet2_01.png";' });
  assert.deepEqual(findLeaks(dir, ['sheet2_', 'eval/private', '__private']), [
    { file: 'a.js', needle: 'sheet2_' },
    { file: 'a.js', needle: '__private' },
  ]);
});

test('a global RegExp needle matches in every file, not only the first', (t) => {
  const needle = /leak/g;
  const dir = tempDir(t, { 'a.js': 'leak', 'b.js': 'leak' });
  assert.deepEqual(findLeaks(dir, [needle]), [
    { file: 'a.js', needle },
    { file: 'b.js', needle },
  ]);
});

test('an empty folder has no findings and a missing folder throws', (t) => {
  const dir = tempDir(t, {});
  assert.deepEqual(findLeaks(dir, ['x']), []);
  assert.throws(() => findLeaks(join(dir, 'missing'), ['x']));
});

test('rejects needles that are not a non-empty string or a RegExp', (t) => {
  const dir = tempDir(t, { 'a.js': 'x' });
  assert.throws(() => findLeaks(dir, ['']), TypeError);
  assert.throws(() => findLeaks(dir, [undefined]), TypeError);
});

test('readEnvValue reads unquoted and quoted values, the last definition winning', (t) => {
  const dir = tempDir(t, {
    'plain.env': '# comentario\nOTHER=1\nKEY=abc-123\n',
    'double.env': 'KEY="abc 123"\r\n',
    'single.env': "export KEY='abc'\n",
    'comment.env': 'KEY=abc-123 # el token\n',
    'twice.env': 'KEY=first\nKEY=second\n',
  });
  assert.equal(readEnvValue(join(dir, 'plain.env'), 'KEY'), 'abc-123');
  assert.equal(readEnvValue(join(dir, 'double.env'), 'KEY'), 'abc 123');
  assert.equal(readEnvValue(join(dir, 'single.env'), 'KEY'), 'abc');
  assert.equal(readEnvValue(join(dir, 'comment.env'), 'KEY'), 'abc-123');
  assert.equal(readEnvValue(join(dir, 'twice.env'), 'KEY'), 'second');
});

test('readEnvValue gives undefined for a missing file, a missing key or an empty value', (t) => {
  const dir = tempDir(t, { 'a.env': 'KEY=\nKEYS=abc\n# KEY=commented\n' });
  assert.equal(readEnvValue(join(dir, 'missing.env'), 'KEY'), undefined);
  assert.equal(readEnvValue(join(dir, 'a.env'), 'OTHER'), undefined);
  assert.equal(readEnvValue(join(dir, 'a.env'), 'KEY'), undefined);
});
