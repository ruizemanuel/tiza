import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const PRIVATE_DIR = fileURLToPath(new URL('../eval/private', import.meta.url))
const CONTENT_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json' }

/** Archivos de la carpeta, con rutas relativas separadas por '/'. */
function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((rel) => statSync(join(dir, rel)).isFile())
    .map((rel) => rel.split(sep).join('/'))
    .sort()
}

/**
 * Solo en desarrollo: sirve `eval/private/` (letra de otras personas, fuera de git) bajo `/__private/`,
 * y en `/__private/` mismo, un índice JSON con las rutas de sus archivos. Nada de esto llega a `web/dist`.
 * Sin la carpeta responde 404, y la página ofrece solo lo público.
 */
function privateEval(): Plugin {
  return {
    name: 'tiza-private-eval',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__private', (req, res) => {
        const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
        if (!existsSync(PRIVATE_DIR)) {
          res.statusCode = 404
          res.end('eval/private no existe')
          return
        }
        if (path === '/') {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify(listFiles(PRIVATE_DIR)))
          return
        }
        const file = resolve(PRIVATE_DIR, `.${path}`)
        if (!file.startsWith(PRIVATE_DIR + sep) || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404
          res.end('no existe')
          return
        }
        res.setHeader('Content-Type', CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-store')
        res.end(readFileSync(file))
      })
    },
  }
}

/** Los SDK grandes de Firebase, cada uno en su chunk. */
const FIREBASE_OWN_CHUNK = new Set(['ai', 'app-check', 'auth', 'firestore', 'remote-config'])

/**
 * El chunk de un módulo de `@firebase/*`: `firebase-firestore`, `firebase-auth`… para los SDK grandes, `firebase` para
 * el resto (app, util, component…). Juntos pasan los 500 kB del aviso de Vite. null: el módulo no es de Firebase.
 */
function firebaseChunk(id: string): string | null {
  const pkg = /node_modules[\\/]@firebase[\\/]([^\\/]+)/.exec(id)?.[1]
  if (!pkg) return null
  return FIREBASE_OWN_CHUNK.has(pkg) ? `firebase-${pkg}` : 'firebase'
}

/**
 * La app instalable con carcasa sin conexión (service worker de Workbox). Se precarga TODA la carcasa, con los chunks
 * perezosos (lectura, revisión, resultados, Firebase AI, el motor de lectura) y el `.wasm` de zxing: tras una visita
 * con conexión, recargar sin red abre cualquier página y deja arrancar el motor de lectura. Quedan fuera las fotos y
 * la lectura grabada de la demo (`demo/`), que se piden a la red. Sin `runtimeCaching`: Firestore, Auth, App Check,
 * Remote Config y AI Logic son de otro origen y tienen su propio manejo sin conexión.
 */
const PWA = VitePWA({
  // 'prompt', no 'autoUpdate': con skipWaiting y clientsClaim, el service worker nuevo se activa en la primera carga
  // tras un despliegue, borra de la precarga los chunks viejos y toma la pestaña abierta, que sigue corriendo la
  // versión vieja: su próximo chunk perezoso (con otro hash) lo pide a la red, Hosting responde con index.html y la
  // importación dinámica falla. Con 'prompt' el nuevo espera: la pestaña abierta conserva su versión, servida desde la
  // precarga vieja, hasta que el usuario pulsa Recargar en el aviso (src/app/useUpdateNotice.ts) o se cierran todas las
  // pestañas y la app instalada; entonces sirve la versión nueva. Sin skipWaiting ni clientsClaim: el service worker
  // solo salta la espera con el mensaje de ese botón.
  // Con varias pestañas: pulsar Recargar recarga solo esa pestaña (useUpdateNotice cambia el `location.reload()` que
  // el complemento haría en todas). Las otras muestran el aviso otra vez, aunque lo hayan cerrado, y siguen con su
  // versión; si una abre una página cuyo código cambió, PageBoundary muestra "Tiza se actualizó en otra pestaña" en
  // lugar de la página. Cerrar el aviso vale hasta la próxima carga de esa pestaña.
  registerType: 'prompt',
  // El registro lo hace `virtual:pwa-register/react` en la app: sin segundo script `registerSW.js`.
  injectRegister: false,
  // Sin service worker en `vite` dev: /lab, HMR y las comprobaciones siguen como antes.
  devOptions: { enabled: false },
  manifest: {
    name: 'Tiza',
    short_name: 'Tiza',
    description: 'Paper exit tickets that read themselves.',
    lang: 'en',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // Los tokens de src/app/theme.css: el verde pizarrón (--tz-chalk) y el papel (--tz-paper).
    theme_color: '#2f6b4f',
    background_color: '#faf8f3',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  },
  workbox: {
    globPatterns: ['**/*.{js,css,html,svg,wasm}'],
    globIgnores: ['demo/photos/**'],
    // Una navegación sin red abre la app; las URL reservadas de Firebase Hosting (`/__/auth/handler`,
    // `/__/firebase/init.json`) llegan siempre a la red: el inicio de sesión con Google por redirección depende de ellas.
    navigateFallback: 'index.html',
    navigateFallbackDenylist: [/^\/__\//],
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), privateEval(), PWA],
  build: {
    // El chunk del SDK de Firestore solo pasa apenas los 500 kB desde que la app espera las escrituras pendientes
    // (waitForPendingWrites, en addMisconception). Es un único módulo del SDK: no se puede partir más.
    chunkSizeWarningLimit: 520,
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: firebaseChunk, debugName: 'firebase' }] } },
    },
  },
})
