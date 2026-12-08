// `import './components/OverviewView?page-css'` brings in the stylesheets a page
// imports (directly or through its components), in the order a static import of
// the page would have, without the page's code. App.tsx keeps one of these where
// each page's import used to be, so pages can load on demand (src/pages.ts) while
// the first sheet stays exactly what it was, rule for rule and in the same order.
//
// Why it matters: Vite puts a lazily loaded module's CSS after the first sheet's,
// so a page's rules would land after styles.css and shell.css and win ties they
// used to lose. Tailwind's utilities sit in @layer and are not affected, but
// unlayered rules are, and hundreds of equal-specificity pairs flip.
//
// Only static imports are followed: a page's own lazy parts (the prompt editor,
// noVNC, the Home admin) keep their separate sheets, as before.
import type { Plugin } from 'vite'

const SUFFIX = '?page-css'
const PREFIX = '\0page-css:'
const isCss = (id: string): boolean => /\.css(\?|$)/.test(id) && !/[?&](inline|url|raw)\b/.test(id)

/**
 * `splitSheets`: the chunks allowed a stylesheet of their own (a page's lazy parts,
 * by chunk name). Any other sheet besides the first fails the build: it means a
 * page's styles left the first sheet, almost always a page added to pages.ts
 * without its `?page-css` import in App.tsx.
 */
export function pageCss({ splitSheets = [] }: { splitSheets?: string[] } = {}): Plugin {
  let serve = false
  return {
    name: 'totem-page-css',
    enforce: 'pre',
    configResolved(config) { serve = config.command === 'serve' },
    // Before anything is written: a failing build leaves dist as it was.
    generateBundle(_options, bundle) {
      const strays = Object.keys(bundle)
        .filter((name) => /\.css$/.test(name))
        .map((name) => name.replace(/^.*\//, '').replace(/-[\w-]{8}\.css$/, ''))
        .filter((chunk) => chunk !== 'index' && !splitSheets.includes(chunk))
      if (strays.length) {
        this.error(`page-css: ${strays.join(', ')} got a stylesheet of its own, which would load after the first sheet and change the cascade. Add an import of the page with ?page-css to App.tsx where its static import would sit (see web/page-css.ts), or list a lazy part's sheet in splitSheets in vite.config.ts.`)
      }
    },
    async resolveId(source, importer) {
      if (!source.endsWith(SUFFIX)) return null
      const target = await this.resolve(source.slice(0, -SUFFIX.length), importer, { skipSelf: true })
      if (!target) return null
      return PREFIX + target.id
    },
    async load(id) {
      if (!id.startsWith(PREFIX)) return null
      // The dev server loads each page's CSS with the page; order only matters in a build.
      if (serve) return ''
      const sheets: string[] = []
      const seen = new Set<string>()
      const walk = async (moduleId: string): Promise<void> => {
        // A page's styles named from inside another page's tree: that page's own.
        if (moduleId.startsWith(PREFIX)) moduleId = moduleId.slice(PREFIX.length)
        if (seen.has(moduleId)) return
        seen.add(moduleId)
        if (isCss(moduleId)) { sheets.push(moduleId); return }
        // Its static imports in source order, the order a static import evaluates
        // them, resolved here rather than with this.load's resolveDependencies,
        // which waits on modules still loading (a cycle through a ?page-css import).
        const info = await this.load({ id: moduleId })
        // `importKind`/`exportKind` are TypeScript's, beyond the ESTree types.
        for (const node of (info.ast?.body || []) as any[]) {
          if (!/^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/.test(node.type) || !node.source) continue
          if (node.importKind === 'type' || node.exportKind === 'type') continue
          const dep = await this.resolve(node.source.value, moduleId)
          if (dep && !dep.external) await walk(dep.id)
        }
      }
      await walk(id.slice(PREFIX.length))
      // A CSS module (`*.module.css`) counts as free of side effects, so a bare import
      // of one would be dropped: bind it, and keep this module whole.
      const lines = sheets.map((s, i) => /\.module\.css(\?|$)/.test(s) ? `import m${i} from ${JSON.stringify(s)}\nkeep.push(m${i})` : `import ${JSON.stringify(s)}`)
      return { code: `const keep = []\n${lines.join('\n')}\nexport default keep`, moduleSideEffects: 'no-treeshake' }
    },
  }
}
