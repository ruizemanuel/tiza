import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('los vectores de Swift son copia exacta de los de shared', () => {
  const src = new URL('../vectors/', import.meta.url);
  const dst = new URL('../../ios/TizaCore/Tests/TizaCoreTests/Vectors/', import.meta.url);
  for (const f of readdirSync(src)) {
    expect(readFileSync(new URL(f, dst), 'utf8'), f).toBe(readFileSync(new URL(f, src), 'utf8'));
  }
});
