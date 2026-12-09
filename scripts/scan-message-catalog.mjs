const catalogFile = /(?:^|\/)(?:i18n|l10n|locales?|translations?|messages)\/.+\.json$/i
const maxBytes = 2 * 1024 * 1024

/** @typedef {{key: string, path: string, importer: string}} CatalogMessage */
/** Find an exact string in a flat JSON catalog imported by the same application.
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
  /** @param {string} owner */
  function messages(owner) {
    /** @type {Map<string, CatalogMessage | undefined>} */
    const index = new Map()
    let bytes = 0
    for (const [file, importers] of importsByFile) {
      if (!catalogFile.test(file)) continue
      const importer = [...importers].find(name => implementations.has(name) && scope(name) === owner)
      if (!importer) continue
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
    let index = cache.get(owner)
    if (!index) cache.set(owner, index = messages(owner))
    return index.get(text)
  }
}
