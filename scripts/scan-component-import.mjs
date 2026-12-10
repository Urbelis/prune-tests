import { posix as path } from 'node:path'
import ts from 'typescript'

/**
 * A snapshot can omit its import configuration. Offer possible local modules
 * to component reviews without adding inferred edges to the dependency graph.
 * @param {string[]} files
 * @param {(file: string) => string | undefined} read
 * @returns {(specifier: string, importer: string) => {kind: 'inferred', path: string} | {kind: 'missing'} | undefined}
 */
export function partialComponentImports(files, read) {
  const tracked = new Set(files)
  const settings = new Map()
  function config(file) {
    if (!settings.has(file)) {
      const text = read(file)
      const parsed = text && ts.parseConfigFileTextToJson(file, text)
      settings.set(file, parsed && !parsed.error ? parsed.config : undefined)
    }
    return settings.get(file)
  }
  return (specifier, importer) => {
    const relative = /^\.{1,2}\//.test(specifier)
    let configured = false
    let stem = path.join(path.dirname(importer), specifier)
    if (!relative) {
      const source = /^(?:.*\/)?src\//.exec(importer)?.[0]
      if (!source || !/^[\w-]+(?:\/[\w-]+)+$/.test(specifier)) return
      const name = specifier.split('/')[0]
      for (let dir = path.dirname(importer); ; dir = path.dirname(dir)) {
        for (const file of ['tsconfig.json', 'jsconfig.json'].map(name => path.join(dir, name)).filter(name => tracked.has(name))) {
          const project = config(file), options = project?.compilerOptions
          if (project?.extends || typeof options?.baseUrl !== 'string' || path.join(dir, options.baseUrl) !== source.slice(0, -1) ||
              options.paths || options.moduleSuffixes || options.rootDirs) return
          configured = true
        }
        const manifest = path.join(dir, 'package.json')
        if (tracked.has(manifest)) {
          const pkg = config(manifest)
          if (!pkg || ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some(key =>
            Object.hasOwn(pkg[key] ?? {}, name))) return
        }
        if (path.dirname(dir) === dir) break
      }
      stem = source + specifier
    }
    if (stem.startsWith('../') || path.isAbsolute(stem) || tracked.has(stem) || tracked.has(stem + '/package.json')) return
    const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.d.ts', '.d.mts', '.d.cts', '.json']
    const matches = [stem, stem + '/index'].flatMap(base => extensions.map(ext => base + ext)).filter(file => tracked.has(file))
    if (!matches.length) return {kind: 'missing'}
    if (!relative && !configured && matches.length === 1 && !/\.d\.[cm]?ts$|\.json$/.test(matches[0])) return {kind: 'inferred', path: matches[0]}
  }
}
