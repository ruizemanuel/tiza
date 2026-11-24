// Looks for what must not be published: secrets, development paths, other people's handwriting. On a build, it is used
// by scripts/deploy.mjs before each deploy; on the git index (with ios/), by the tests of this file.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * The assignment of the App Check debug token (`self.FIREBASE_APPCHECK_DEBUG_TOKEN = …`), which web/src/firebase.ts
 * does only in development. The name alone is no use as a needle: the App Check SDK itself names it in `typeof …!=` and `===`.
 */
export const DEBUG_TOKEN_ASSIGNMENT = /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/;

/** A Google API key, like the `API_KEY` of GoogleService-Info.plist: `AIza` and 35 more characters. */
export const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{35}/;

/**
 * A signing team written in an Xcode project: what Xcode adds when a team is chosen in its interface
 * (`DEVELOPMENT_TEAM = …;` in the settings, `DevelopmentTeam = …;` in the target attributes). The team goes only in
 * ios/Tiza/Config/Local.xcconfig, which git ignores; the shape of an .xcconfig carries no `;`.
 */
export const SIGNING_TEAM_IN_PROJECT = /\b(?:DEVELOPMENT_TEAM|DevelopmentTeam)\s*=\s*"?[A-Z0-9]{10}"?\s*;/;

/**
 * What git never tracks, with the label a finding shows: the Firebase app file, the values of each Mac for Xcode, the
 * Xcode user data and its build output. The paths are separated by '/'.
 */
export const FORBIDDEN_PATHS = [
  { label: 'GoogleService-Info.plist (Firebase app file)', pattern: /(?:^|\/)GoogleService-Info[^/]*$/ },
  { label: 'Local.xcconfig (signing team and URL scheme of a Mac)', pattern: /(?:^|\/)Local\.xcconfig$/ },
  { label: 'xcuserdata (Xcode user data)', pattern: /(?:^|\/)xcuserdata\// },
  { label: 'DerivedData (Xcode build output)', pattern: /(?:^|\/)DerivedData\// },
];

/** The forbidden paths of the list, in their order, each with the label of the first rule it breaks. */
export function findForbiddenPaths(paths) {
  const findings = [];
  for (const path of paths) {
    const rule = FORBIDDEN_PATHS.find(({ pattern }) => pattern.test(path));
    if (rule) findings.push({ path, label: rule.label });
  }
  return findings;
}

/**
 * The files git tracks in `root` (those of the index, also the added and uncommitted ones), with paths separated by
 * '/', in the order of `git ls-files`. Throws if git fails, for example outside a repository.
 */
export function trackedFiles(root) {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ls-files failed: ${(result.stderr ?? '').trim()}`);
  return result.stdout.split('\0').filter((path) => path.length > 0);
}

/** The files of the folder, with relative paths separated by '/', in order. A folder that does not exist throws. */
export function listFiles(dir) {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((rel) => statSync(join(dir, rel)).isFile())
    .map((rel) => rel.split(sep).join('/'))
    .sort();
}

/**
 * Each (file, needle) pair in which the needle appears, in file order and then needle order: `[{ file, needle }]`,
 * with `file` relative to `dir`. It reads every file, binaries too: an ASCII text is found just the same among bytes
 * that are not UTF-8. A needle is a non-empty text or a RegExp; a RegExp with `g` carries no state between files.
 */
export function findLeaks(dir, needles) {
  return findLeaksIn(dir, listFiles(dir), needles);
}

/** Like findLeaks, on these files of `dir` (relative paths separated by '/'), in the given order. */
export function findLeaksIn(dir, files, needles) {
  for (const needle of needles) {
    const valid = needle instanceof RegExp || (typeof needle === 'string' && needle.length > 0);
    if (!valid) throw new TypeError('Each needle is a non-empty text or a RegExp');
  }
  const findings = [];
  for (const file of files) {
    const content = readFileSync(join(dir, file), 'utf8');
    for (const needle of needles) {
      // search() always starts from 0 and does not touch lastIndex, unlike test() with a global RegExp.
      const found = typeof needle === 'string' ? content.includes(needle) : content.search(needle) !== -1;
      if (found) findings.push({ file, needle });
    }
  }
  return findings;
}

/**
 * The value of `key` in an .env file, as Vite reads it: `KEY=value`, quoted or not, with an optional `export` and a
 * ` # …` comment after an unquoted value; if the key is repeated, the last one wins.
 * undefined if there is no file, the key is not there or the value is empty.
 */
export function readEnvValue(file, key) {
  if (!existsSync(file)) return undefined;
  let value;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([\w.-]+)\s*=(.*)$/.exec(line);
    if (!match || match[1] !== key) continue;
    const raw = match[2].trim();
    const quote = raw[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      const end = raw.indexOf(quote, 1);
      value = end === -1 ? raw.slice(1) : raw.slice(1, end);
    } else {
      value = raw.replace(/\s+#.*$/, '').trim();
    }
  }
  return value || undefined;
}
