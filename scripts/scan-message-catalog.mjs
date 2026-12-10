const catalogFile = /(?:^|\/)(?:i18n|l10n|locales?|translations?|messages)\/.+\.json$/i
const maxBytes = 2 * 1024 * 1024
const sourceRoot = path => path.match(/^((?:[^/]+\/)*?src)\//)?.[1]

/** @typedef {{key: string, path: string, importer?: string}} CatalogMessage */
/** Find exact strings in linked catalogs or in the same partial application's source tree.
 * @param {Set<string>} tracked
 * @param {Map<string, Set<string>>} importsByFile
 * @param {Set<string>} implementations
 * @param {(path:string, limit:number) => string | undefined} read
 */
export function messageLookup(tracked, importsByFile, implementations, read) {
  /** @param {string} filename */
  function scope(filename) {
    const parts = filename.split('/')
    while (parts.length > 1) {
      parts.pop()
      const dir = parts.join('/')
      if (tracked.has(`${dir}/package.json`) || tracked.has(`${dir}/tsconfig.json`)) return dir
    }
    return '.'
  }
  /** @type {Map<string, Map<string, CatalogMessage | undefined>>} */
  const cache = new Map()
  /** @param {Map<string, string | undefined>} files */
  function messages(files) {
    /** @type {Map<string, CatalogMessage | undefined>} */
    const index = new Map()
    let bytes = 0
    for (const [file, importer] of files) {
      const content = read(file, maxBytes)
      if (content === undefined || content.length > maxBytes || (bytes += new TextEncoder().encode(content).byteLength) > 8 * maxBytes) return new Map()
      let entries
      try {
        entries = JSON.parse(content)
      } catch {
        return new Map()
      }
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue
      for (const [key, value] of Object.entries(entries)) {
        if (typeof value !== 'string') continue
        index.set(value, index.has(value) ? undefined : {key, path: file, importer})
      }
    }
    return index
  }
  /** @param {string} text @param {string} sourcePath @returns {CatalogMessage | undefined} */
  return (text, sourcePath) => {
    const owner = scope(sourcePath)
    const root = sourceRoot(sourcePath)
    const cacheKey = JSON.stringify([owner, root])
    let index = cache.get(cacheKey)
    if (!index) {
      /** @type {Map<string, string | undefined>} */
      const files = new Map()
      for (const [file, importers] of importsByFile) {
        if (!catalogFile.test(file)) continue
        const importer = [...importers].find(name => implementations.has(name) && scope(name) === owner)
        if (importer) files.set(file, importer)
      }
      if (!files.size && root) {
        for (const file of tracked) {
          if (file.startsWith(root + '/') && /^(?:i18n|l10n|locales?|translations?|messages)\/.+\.json$/i.test(file.slice(root.length + 1)) &&
              scope(file) === owner && !importsByFile.get(file)?.size) files.set(file, undefined)
        }
      }
      cache.set(cacheKey, index = messages(files))
    }
    return index.get(text)
  }
}
