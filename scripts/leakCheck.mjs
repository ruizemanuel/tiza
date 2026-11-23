// Busca lo que no debe publicarse: secretos, rutas de desarrollo, letra de otras personas. En un build, lo usa
// scripts/deploy.mjs antes de cada despliegue; en el índice de git (con ios/), lo usan las pruebas de este archivo.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * La asignación del debug token de App Check (`self.FIREBASE_APPCHECK_DEBUG_TOKEN = …`), que web/src/firebase.ts hace
 * solo en desarrollo. El nombre solo no sirve de aguja: el propio SDK de App Check lo nombra en `typeof …!=` y `===`.
 */
export const DEBUG_TOKEN_ASSIGNMENT = /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/;

/** Una clave de API de Google, como la `API_KEY` de GoogleService-Info.plist: `AIza` y 35 caracteres más. */
export const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{35}/;

/**
 * Un equipo de firma escrito en un proyecto de Xcode: lo que Xcode agrega al elegir un equipo en su interfaz
 * (`DEVELOPMENT_TEAM = …;` en los ajustes, `DevelopmentTeam = …;` en los atributos del target). El equipo va solo en
 * ios/Tiza/Config/Local.xcconfig, que git ignora; la forma de un .xcconfig no lleva `;`.
 */
export const SIGNING_TEAM_IN_PROJECT = /\b(?:DEVELOPMENT_TEAM|DevelopmentTeam)\s*=\s*"?[A-Z0-9]{10}"?\s*;/;

/**
 * Lo que git nunca sigue, con la etiqueta que muestra un hallazgo: el archivo de la app de Firebase, los valores de
 * cada Mac para Xcode, los datos de usuario de Xcode y su salida de compilación. Las rutas van separadas por '/'.
 */
export const FORBIDDEN_PATHS = [
  { label: 'GoogleService-Info.plist (archivo de la app de Firebase)', pattern: /(?:^|\/)GoogleService-Info[^/]*$/ },
  { label: 'Local.xcconfig (equipo de firma y esquema de URL de una Mac)', pattern: /(?:^|\/)Local\.xcconfig$/ },
  { label: 'xcuserdata (datos de usuario de Xcode)', pattern: /(?:^|\/)xcuserdata\// },
  { label: 'DerivedData (salida de compilación de Xcode)', pattern: /(?:^|\/)DerivedData\// },
];

/** Las rutas prohibidas de la lista, en su orden, cada una con la etiqueta de la primera regla que rompe. */
export function findForbiddenPaths(paths) {
  const findings = [];
  for (const path of paths) {
    const rule = FORBIDDEN_PATHS.find(({ pattern }) => pattern.test(path));
    if (rule) findings.push({ path, label: rule.label });
  }
  return findings;
}

/**
 * Los archivos que git sigue en `root` (los del índice, también los agregados y sin commit), con rutas separadas por
 * '/', en el orden de `git ls-files`. Tira si git falla, por ejemplo fuera de un repositorio.
 */
export function trackedFiles(root) {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ls-files falló: ${(result.stderr ?? '').trim()}`);
  return result.stdout.split('\0').filter((path) => path.length > 0);
}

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
  return findLeaksIn(dir, listFiles(dir), needles);
}

/** Como findLeaks, sobre estos archivos de `dir` (rutas relativas separadas por '/'), en el orden dado. */
export function findLeaksIn(dir, files, needles) {
  for (const needle of needles) {
    const valid = needle instanceof RegExp || (typeof needle === 'string' && needle.length > 0);
    if (!valid) throw new TypeError('Cada aguja es un texto no vacío o una RegExp');
  }
  const findings = [];
  for (const file of files) {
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
