// Regenerates the vectors that come from the TypeScript code (registry.json, contracts.json, web.json and demo.json in
// shared/vectors), then copies every vector to the TizaCore test resources. The swiftVectors tests build each file in
// memory; with UPDATE_VECTORS=1 they write it instead of comparing. Works on macOS and Windows.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = { ...process.env, UPDATE_VECTORS: '1' };

/** Runs a command from the repository root and stops this script if it fails. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// On Windows, npm is npm.cmd, which Node only starts through a shell.
const npmOptions = { env, shell: process.platform === 'win32' };
run('npm', ['test', '-w', 'shared', '--', 'swiftVectors'], npmOptions);
run('npm', ['test', '-w', 'web', '--', 'swiftVectors'], npmOptions);
run(process.execPath, [fileURLToPath(new URL('sync-vectors.mjs', import.meta.url))]);
