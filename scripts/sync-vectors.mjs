// Copies shared/vectors/*.json to the TizaCore test resources, byte by byte.
// The vectors are the contract between TypeScript and Swift: they are edited only in shared/vectors.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';

const src = new URL('../shared/vectors/', import.meta.url);
const dst = new URL('../ios/TizaCore/Tests/TizaCoreTests/Vectors/', import.meta.url);
const isVector = (name) => name.endsWith('.json');

mkdirSync(dst, { recursive: true });
const names = readdirSync(src).filter(isVector);
for (const name of names) copyFileSync(new URL(name, src), new URL(name, dst));
// A vector deleted in shared is not left orphaned on the Swift side.
for (const name of readdirSync(dst).filter(isVector)) {
  if (!names.includes(name)) rmSync(new URL(name, dst));
}
console.log(`vectors:sync: ${names.length} files copied to ios/TizaCore/Tests/TizaCoreTests/Vectors`);
