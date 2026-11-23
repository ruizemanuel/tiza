import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEBUG_TOKEN_ASSIGNMENT,
  FORBIDDEN_PATHS,
  GOOGLE_API_KEY,
  SIGNING_TEAM_IN_PROJECT,
  findForbiddenPaths,
  findLeaks,
  findLeaksIn,
  readEnvValue,
  trackedFiles,
} from './leakCheck.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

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

/** Runs git in `dir` and fails the test if it fails. */
function git(dir, ...args) {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
}

/** The label of the rule whose label starts with `start`. */
function labelOf(start) {
  return FORBIDDEN_PATHS.find((rule) => rule.label.startsWith(start)).label;
}

test('findForbiddenPaths flags the Firebase app file, Local.xcconfig, Xcode user data and build output, nothing else', () => {
  const paths = [
    'ios/DerivedData/Build/Products/Debug-iphonesimulator/Tiza.app/Info.plist',
    'ios/Tiza/Config/Base.xcconfig',
    'ios/Tiza/Config/Local.xcconfig',
    'ios/Tiza/Config/Local.xcconfig.example',
    'ios/Tiza/Tiza.xcodeproj/xcshareddata/xcschemes/Tiza.xcscheme',
    'ios/Tiza/Tiza.xcodeproj/xcuserdata/someone.xcuserdatad/xcschemes/xcschememanagement.plist',
    'ios/Tiza/Tiza/GoogleService-Info-app.tiza.plist',
    'ios/Tiza/Tiza/GoogleService-Info.plist',
    'ios/Tiza/Tiza/Info.plist',
    'web/src/firebase.ts',
  ];
  assert.deepEqual(findForbiddenPaths(paths), [
    { path: paths[0], label: labelOf('DerivedData') },
    { path: paths[2], label: labelOf('Local.xcconfig') },
    { path: paths[5], label: labelOf('xcuserdata') },
    { path: paths[6], label: labelOf('GoogleService-Info') },
    { path: paths[7], label: labelOf('GoogleService-Info') },
  ]);
});

test('a GoogleService-Info.plist or a Local.xcconfig added to the index is found, and only once it is added', (t) => {
  const dir = tempDir(t, {
    'ios/.gitignore': 'Tiza/Config/Local.xcconfig\nTiza/Tiza/GoogleService-Info.plist\n',
    'ios/Tiza/Config/Local.xcconfig': 'DEVELOPMENT_TEAM = ABCDE12345\n',
    'ios/Tiza/Config/Local.xcconfig.example': 'DEVELOPMENT_TEAM = ABCDE12345\n',
    'ios/Tiza/Tiza/GoogleService-Info.plist': '<plist version="1.0"><dict/></plist>\n',
  });
  git(dir, 'init', '-q');
  git(dir, 'add', 'ios/.gitignore', 'ios/Tiza/Config/Local.xcconfig.example');
  assert.deepEqual(trackedFiles(dir), ['ios/.gitignore', 'ios/Tiza/Config/Local.xcconfig.example']);
  assert.deepEqual(findForbiddenPaths(trackedFiles(dir)), []);

  // -f: the .gitignore keeps them out of a plain `git add`, so a leak takes a forced add (or a lost .gitignore).
  git(dir, 'add', '-f', 'ios/Tiza/Tiza/GoogleService-Info.plist', 'ios/Tiza/Config/Local.xcconfig');
  assert.deepEqual(findForbiddenPaths(trackedFiles(dir)), [
    { path: 'ios/Tiza/Config/Local.xcconfig', label: labelOf('Local.xcconfig') },
    { path: 'ios/Tiza/Tiza/GoogleService-Info.plist', label: labelOf('GoogleService-Info') },
  ]);
});

test('trackedFiles throws outside a git repository and for a missing folder', (t) => {
  const dir = tempDir(t, { 'a.txt': 'x' });
  assert.throws(() => trackedFiles(dir), /git ls-files/);
  assert.throws(() => trackedFiles(join(dir, 'missing')));
});

test('the API key and signing team needles catch real values, not the placeholders the repository uses', (t) => {
  const key = 'AIza' + 'Sy0123456789abcdefghijklmnopqrstu-_';
  const dir = tempDir(t, {
    'leaky/GoogleService-Info.plist': `<key>API_KEY</key>\n<string>${key}</string>\n`,
    'leaky/project.pbxproj': '\t\t\t\tDEVELOPMENT_TEAM = ABCDE12345;\n',
    'leaky/attributes.pbxproj': '\t\t\t\t\t\tDevelopmentTeam = ABCDE12345;\n',
    'clean/Local.xcconfig.example': 'DEVELOPMENT_TEAM = ABCDE12345\n',
    'clean/README.md': "xcodebuild … DEVELOPMENT_TEAM=<your team id> build\nAIza is how a key starts\n",
    'clean/project.pbxproj': '\t\t\t\tCODE_SIGN_STYLE = Automatic;\n',
  });
  const files = ['clean/Local.xcconfig.example', 'clean/README.md', 'clean/project.pbxproj',
    'leaky/GoogleService-Info.plist', 'leaky/attributes.pbxproj', 'leaky/project.pbxproj'];
  assert.deepEqual(findLeaksIn(dir, files, [GOOGLE_API_KEY, SIGNING_TEAM_IN_PROJECT]), [
    { file: 'leaky/GoogleService-Info.plist', needle: GOOGLE_API_KEY },
    { file: 'leaky/attributes.pbxproj', needle: SIGNING_TEAM_IN_PROJECT },
    { file: 'leaky/project.pbxproj', needle: SIGNING_TEAM_IN_PROJECT },
  ]);
});

test('this repository tracks no Firebase app file, Local.xcconfig, Xcode user data or build output', () => {
  assert.deepEqual(findForbiddenPaths(trackedFiles(ROOT)), []);
});

test('no file tracked under ios/ holds a Google API key or a signing team', () => {
  // A tracked file deleted from the working tree, not yet staged, has nothing to read.
  const files = trackedFiles(ROOT).filter((path) => path.startsWith('ios/') && existsSync(join(ROOT, path)));
  assert.ok(files.includes('ios/Tiza/Tiza.xcodeproj/project.pbxproj'), 'the Tiza project is tracked');
  assert.deepEqual(findLeaksIn(ROOT, files, [GOOGLE_API_KEY, SIGNING_TEAM_IN_PROJECT]), []);
});
