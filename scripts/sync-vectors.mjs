// Copia shared/vectors/*.json a los recursos de prueba de TizaCore, byte por byte.
// Los vectores son el contrato entre TypeScript y Swift: se editan solo en shared/vectors.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';

const src = new URL('../shared/vectors/', import.meta.url);
const dst = new URL('../ios/TizaCore/Tests/TizaCoreTests/Vectors/', import.meta.url);
const isVector = (name) => name.endsWith('.json');

mkdirSync(dst, { recursive: true });
const names = readdirSync(src).filter(isVector);
for (const name of names) copyFileSync(new URL(name, src), new URL(name, dst));
// Un vector borrado en shared no queda huérfano del lado de Swift.
for (const name of readdirSync(dst).filter(isVector)) {
  if (!names.includes(name)) rmSync(new URL(name, dst));
}
console.log(`vectors:sync: ${names.length} archivos copiados a ios/TizaCore/Tests/TizaCoreTests/Vectors`);
