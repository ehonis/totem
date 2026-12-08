// The service worker (src/sw.ts) is served at /sw.js, its exact path and name, with
// no hash: a registered worker updates only when the browser finds new bytes at the
// URL it registered, so a hashed or renamed file would strand every installed
// worker on the old one. It is not part of the app's bundle either: a worker must
// be one classic script, with no imports and no module wrapper.
//
// So this plugin builds it on its own: esbuild strips the types and nothing else
// (no bundling, no minifying, no syntax lowered for this code), and the result is
// emitted as an asset at `fileName` beside index.html. The dev server answers the
// same path from the same transform. It used to be web/public/sw.js, copied as is.
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { transformWithEsbuild } from 'vite'
import type { Plugin } from 'vite'

/** The worker's script: `entry` (a .ts file) with its types stripped. */
export async function buildServiceWorker(entry: string): Promise<string> {
  const source = await readFile(entry, 'utf8')
  // `tsconfigRaw` as a string: Vite merges the app's tsconfig into an object one, and
  // none of its options (strictness, target) may reach the worker.
  const { code } = await transformWithEsbuild(source, entry, { loader: 'ts', target: 'es2022', sourcemap: false, tsconfigRaw: '{}' })
  return code
}

export function serviceWorker({ entry = 'src/sw.ts', fileName = 'sw.js' }: { entry?: string, fileName?: string } = {}): Plugin {
  let path = entry
  return {
    name: 'totem-service-worker',
    configResolved(config) { path = isAbsolute(entry) ? entry : join(config.root, entry) },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url || '').split('?')[0] !== `/${fileName}`) return next()
        buildServiceWorker(path).then((code) => {
          res.setHeader('content-type', 'text/javascript; charset=utf-8')
          res.setHeader('cache-control', 'no-cache')
          res.end(code)
        }, next)
      })
    },
    async generateBundle() {
      this.addWatchFile(path)
      this.emitFile({ type: 'asset', fileName, source: await buildServiceWorker(path) })
    },
  }
}
