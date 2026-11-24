import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const PRIVATE_DIR = fileURLToPath(new URL('../eval/private', import.meta.url))
const CONTENT_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json' }

/** Files of the folder, with relative paths separated by '/'. */
function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((rel) => statSync(join(dir, rel)).isFile())
    .map((rel) => rel.split(sep).join('/'))
    .sort()
}

/**
 * Development only: serves `eval/private/` (other people's handwriting, outside git) under `/__private/`,
 * and at `/__private/` itself, a JSON index with the paths of its files. None of this reaches `web/dist`.
 * Without the folder it answers 404, and the page offers only what is public.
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
          res.end('eval/private does not exist')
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
          res.end('does not exist')
          return
        }
        res.setHeader('Content-Type', CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-store')
        res.end(readFileSync(file))
      })
    },
  }
}

/** The large Firebase SDKs, each in its own chunk. */
const FIREBASE_OWN_CHUNK = new Set(['ai', 'app-check', 'auth', 'firestore', 'remote-config'])

/**
 * The chunk of an `@firebase/*` module: `firebase-firestore`, `firebase-auth`… for the large SDKs, `firebase` for the
 * rest (app, util, component…). Together they pass the 500 kB of the Vite warning. null: not a Firebase module.
 */
function firebaseChunk(id: string): string | null {
  const pkg = /node_modules[\\/]@firebase[\\/]([^\\/]+)/.exec(id)?.[1]
  if (!pkg) return null
  return FIREBASE_OWN_CHUNK.has(pkg) ? `firebase-${pkg}` : 'firebase'
}

/**
 * The installable app with an offline shell (Workbox service worker). The WHOLE shell is precached, with the lazy
 * chunks (reading, review, results, Firebase AI, the reading engine) and the zxing `.wasm`: after a visit with a
 * connection, reloading offline opens any page and lets the reading engine start. The photos and the recorded reading
 * of the demo (`demo/`) stay out; they are requested from the network. Without `runtimeCaching`: Firestore, Auth, App
 * Check, Remote Config and AI Logic are another origin and have their own offline handling.
 */
const PWA = VitePWA({
  // 'prompt', not 'autoUpdate': with skipWaiting and clientsClaim, the new service worker activates on the first load
  // after a deploy, deletes the old chunks from the precache and takes over the open tab, which keeps running the old
  // version: its next lazy chunk (with another hash) is requested from the network, Hosting answers with index.html and
  // the dynamic import fails. With 'prompt' the new one waits: the open tab keeps its version, served from the old
  // precache, until the user presses Reload in the notice (src/app/useUpdateNotice.ts) or all the tabs and the
  // installed app are closed; then it serves the new version. Without skipWaiting or clientsClaim: the service worker
  // only skips the wait with the message of that button.
  // With several tabs: pressing Reload reloads only that tab (useUpdateNotice changes the `location.reload()` that
  // the plugin would do in all of them). The others show the notice again, even if they closed it, and keep their
  // version; if one opens a page whose code changed, PageBoundary shows "Tiza was updated in another tab" instead of
  // the page. Closing the notice holds until the next load of that tab.
  registerType: 'prompt',
  // The registration is done by `virtual:pwa-register/react` in the app: no second `registerSW.js` script.
  injectRegister: false,
  // No service worker in `vite` dev: /lab, HMR and the checks go on as before.
  devOptions: { enabled: false },
  manifest: {
    name: 'Tiza',
    short_name: 'Tiza',
    description: 'Paper exit tickets that read themselves.',
    lang: 'en',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // The tokens of src/app/theme.css: the chalkboard green (--tz-chalk) and the paper (--tz-paper).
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
    // A navigation with no network opens the app; the reserved Firebase Hosting URLs (`/__/auth/handler`,
    // `/__/firebase/init.json`) always reach the network: Google sign-in by redirect depends on them.
    navigateFallback: 'index.html',
    navigateFallbackDenylist: [/^\/__\//],
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), privateEval(), PWA],
  build: {
    // The Firestore SDK chunk only just passes 500 kB since the app waits for pending writes (waitForPendingWrites, in
    // addMisconception). It is a single SDK module: it cannot be split further.
    chunkSizeWarningLimit: 520,
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: firebaseChunk, debugName: 'firebase' }] } },
    },
  },
})
