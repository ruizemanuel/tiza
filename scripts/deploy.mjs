// Despliegue con controles: node scripts/deploy.mjs [--yes] (o npm run deploy -- --yes).
//   1. se niega si el árbol de git tiene cambios, también archivos sin seguimiento;
//   2. npm run build -w web;
//   3. busca filtraciones en web/dist; cualquier hallazgo detiene todo;
//   4. muestra el commit; sin --yes termina acá;
//   5. npx firebase-tools deploy --only hosting,firestore:rules --project tiza-e1a49.
// El valor del debug token se usa solo como aguja: nunca se muestra, ni siquiera en un hallazgo.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEBUG_TOKEN_ASSIGNMENT, findLeaks, listFiles, readEnvValue } from './leakCheck.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'web', 'dist');
const ENV_FILE = join(ROOT, 'web', '.env.local');
// La lista va entre comillas: en cmd.exe una coma puede separar argumentos.
const DEPLOY_COMMAND = 'npx firebase-tools deploy --only "hosting,firestore:rules" --project tiza-e1a49';

function fail(message) {
  console.error(`deploy: ${message}`);
  process.exit(1);
}

function git(...args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) fail(`git ${args.join(' ')} falló: ${(result.stderr ?? '').trim()}`);
  return result.stdout.trimEnd();
}

/** Corre un comando a la vista y devuelve su código. Un solo texto con shell: en Windows npm y npx son .cmd. */
function run(command) {
  console.log(`\n> ${command}`);
  const result = spawnSync(command, { cwd: ROOT, stdio: 'inherit', shell: true });
  return result.status ?? 1;
}

function requireCleanTree(when) {
  const changes = git('status', '--porcelain');
  if (changes) fail(`el árbol de git tiene cambios ${when}; se despliega solo un commit:\n${changes}`);
}

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--yes');
if (unknown.length > 0) fail(`argumento desconocido: ${unknown.join(' ')}. Uso: node scripts/deploy.mjs [--yes]`);
const confirmed = args.includes('--yes');

// 1.
requireCleanTree('antes del build');

// 2.
if (run('npm run build -w web') !== 0) fail('el build falló');
if (!existsSync(join(DIST, 'index.html'))) fail('web/dist no tiene index.html');

// 3. Cada aguja con su etiqueta, que es lo único que se muestra.
const token = readEnvValue(ENV_FILE, 'VITE_APPCHECK_DEBUG_TOKEN');
const needles = [
  ...(token ? [{ label: 'el valor de VITE_APPCHECK_DEBUG_TOKEN (web/.env.local)', needle: token }] : []),
  { label: 'la asignación de FIREBASE_APPCHECK_DEBUG_TOKEN', needle: DEBUG_TOKEN_ASSIGNMENT },
  { label: '__private (servidor de desarrollo)', needle: '__private' },
  { label: 'eval/private (letra de otras personas)', needle: 'eval/private' },
  { label: 'sheet2_ (letra de otra persona)', needle: 'sheet2_' },
];
const labelOf = new Map(needles.map(({ label, needle }) => [needle, label]));
const findings = findLeaks(DIST, needles.map(({ needle }) => needle));
if (findings.length > 0) {
  for (const { file, needle } of findings) console.error(`  web/dist/${file}: ${labelOf.get(needle)}`);
  fail(`${findings.length} hallazgo(s) en web/dist; no se despliega`);
}
const fileCount = listFiles(DIST).length;
const tokenNote = token ? 'con el valor de VITE_APPCHECK_DEBUG_TOKEN' : 'sin VITE_APPCHECK_DEBUG_TOKEN en web/.env.local';
console.log(`\nSin filtraciones: ${fileCount} archivos de web/dist contra ${needles.length} agujas (${tokenNote}).`);

// 4. El build tiene que corresponder al commit que se muestra.
requireCleanTree('después del build');
console.log(`Commit: ${git('log', '-1', '--format=%H %s')}`);
if (!confirmed) {
  console.log('Sin --yes no se despliega. Para publicar: npm run deploy -- --yes');
  process.exit(0);
}

// 5.
process.exit(run(DEPLOY_COMMAND));
