// Deploy with checks: node scripts/deploy.mjs [--yes] (or npm run deploy -- --yes).
//   1. refuses if the git tree has changes, untracked files included;
//   2. npm run build -w web;
//   3. looks for leaks in web/dist; any finding stops everything;
//   4. shows the commit; without --yes it ends here;
//   5. npx firebase-tools deploy --only hosting,firestore:rules --project tiza-e1a49.
// The value of the debug token is used only as a needle: it is never shown, not even in a finding.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEBUG_TOKEN_ASSIGNMENT, findLeaks, listFiles, readEnvValue } from './leakCheck.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'web', 'dist');
const ENV_FILE = join(ROOT, 'web', '.env.local');
// The list is quoted: in cmd.exe a comma can separate arguments.
const DEPLOY_COMMAND = 'npx firebase-tools deploy --only "hosting,firestore:rules" --project tiza-e1a49';

function fail(message) {
  console.error(`deploy: ${message}`);
  process.exit(1);
}

function git(...args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) fail(`git ${args.join(' ')} failed: ${(result.stderr ?? '').trim()}`);
  return result.stdout.trimEnd();
}

/** Runs a command in plain sight and returns its exit code. A single text with a shell: on Windows npm and npx are .cmd. */
function run(command) {
  console.log(`\n> ${command}`);
  const result = spawnSync(command, { cwd: ROOT, stdio: 'inherit', shell: true });
  return result.status ?? 1;
}

function requireCleanTree(when) {
  const changes = git('status', '--porcelain');
  if (changes) fail(`the git tree has changes ${when}; only a commit is deployed:\n${changes}`);
}

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--yes');
if (unknown.length > 0) fail(`unknown argument: ${unknown.join(' ')}. Usage: node scripts/deploy.mjs [--yes]`);
const confirmed = args.includes('--yes');

// 1.
requireCleanTree('before the build');

// 2.
if (run('npm run build -w web') !== 0) fail('the build failed');
if (!existsSync(join(DIST, 'index.html'))) fail('web/dist has no index.html');

// 3. Each needle with its label, which is the only thing shown.
const token = readEnvValue(ENV_FILE, 'VITE_APPCHECK_DEBUG_TOKEN');
const needles = [
  ...(token ? [{ label: 'the value of VITE_APPCHECK_DEBUG_TOKEN (web/.env.local)', needle: token }] : []),
  { label: 'the assignment of FIREBASE_APPCHECK_DEBUG_TOKEN', needle: DEBUG_TOKEN_ASSIGNMENT },
  { label: '__private (development server)', needle: '__private' },
  { label: 'eval/private (handwriting of other people)', needle: 'eval/private' },
  { label: 'sheet2_ (handwriting of another person)', needle: 'sheet2_' },
];
const labelOf = new Map(needles.map(({ label, needle }) => [needle, label]));
const findings = findLeaks(DIST, needles.map(({ needle }) => needle));
if (findings.length > 0) {
  for (const { file, needle } of findings) console.error(`  web/dist/${file}: ${labelOf.get(needle)}`);
  fail(`${findings.length} finding(s) in web/dist; not deploying`);
}
const fileCount = listFiles(DIST).length;
const tokenNote = token ? 'with the value of VITE_APPCHECK_DEBUG_TOKEN' : 'without VITE_APPCHECK_DEBUG_TOKEN in web/.env.local';
console.log(`\nNo leaks: ${fileCount} files of web/dist against ${needles.length} needles (${tokenNote}).`);

// 4. The build has to match the commit that is shown.
requireCleanTree('after the build');
console.log(`Commit: ${git('log', '-1', '--format=%H %s')}`);
if (!confirmed) {
  console.log('Without --yes nothing is deployed. To publish: npm run deploy -- --yes');
  process.exit(0);
}

// 5.
process.exit(run(DEPLOY_COMMAND));
