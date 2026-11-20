// Busca en un build lo que no debe publicarse: secretos, rutas de desarrollo, letra de otras personas.
// Lo usa scripts/deploy.mjs antes de cada despliegue.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * La asignación del debug token de App Check (`self.FIREBASE_APPCHECK_DEBUG_TOKEN = …`), que web/src/firebase.ts hace
 * solo en desarrollo. El nombre solo no sirve de aguja: el propio SDK de App Check lo nombra en `typeof …!=` y `===`.
 */
export const DEBUG_TOKEN_ASSIGNMENT = /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/;

/** Los archivos de la carpeta, con rutas relativas separadas por '/', en orden. Una carpeta que no existe tira. */
export function listFiles(dir) {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((rel) => statSync(join(dir, rel)).isFile())
    .map((rel) => rel.split(sep).join('/'))
    .sort();
}

/**
 * Cada par (archivo, aguja) en que la aguja aparece, en orden de archivo y después de aguja: `[{ file, needle }]`,
 * con `file` relativo a `dir`. Lee todo archivo, también los binarios: un texto ASCII se encuentra igual entre bytes
 * que no son UTF-8. Una aguja es un texto no vacío o una RegExp; una RegExp con `g` no arrastra estado entre archivos.
 */
export function findLeaks(dir, needles) {
  for (const needle of needles) {
    const valid = needle instanceof RegExp || (typeof needle === 'string' && needle.length > 0);
    if (!valid) throw new TypeError('Cada aguja es un texto no vacío o una RegExp');
  }
  const findings = [];
  for (const file of listFiles(dir)) {
    const content = readFileSync(join(dir, file), 'utf8');
    for (const needle of needles) {
      // search() siempre arranca de 0 y no toca lastIndex, a diferencia de test() con una RegExp global.
      const found = typeof needle === 'string' ? content.includes(needle) : content.search(needle) !== -1;
      if (found) findings.push({ file, needle });
    }
  }
  return findings;
}

/**
 * El valor de `key` en un archivo .env, como lo lee Vite: `KEY=valor`, entre comillas o sin ellas, con `export`
 * opcional y un comentario ` # …` después de un valor sin comillas; si la clave se repite, vale la última.
 * undefined si no hay archivo, no está la clave o el valor está vacío.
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
