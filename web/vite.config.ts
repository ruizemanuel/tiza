import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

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

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), privateEval()],
})
