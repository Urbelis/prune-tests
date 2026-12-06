import ts from 'typescript'
import { testApiBindings } from './scan-warnings.mjs'

/** Find exports bound to Playwright's test function or an extension declared in this module.
 * @param {ts.SourceFile} source
 */
function fixtureExports(source) {
  /** @type {Map<string, boolean>} */
  const exports = new Map()
  if ('parseDiagnostics' in source && Array.isArray(source.parseDiagnostics) && source.parseDiagnostics.length) return exports
  const { api } = testApiBindings(source, 'playwright')
  /** @param {string} name @param {ts.Expression} expression */
  function add(name, expression) {
    if (api(expression)?.join('.') === 'test')
      exports.set(name, api(expression, true)?.join('.') === 'test')
  }
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement) && statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const item of statement.declarationList.declarations)
        if (ts.isIdentifier(item.name)) add(item.name.text, item.name)
    }
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) add('default', statement.expression)
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || statement.isTypeOnly) continue
    if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const item of statement.exportClause.elements)
        if (!item.isTypeOnly) add(item.name.text, item.propertyName ?? item.name)
    }
  }
  return exports
}

/** Consult only tracked sources accepted by the current scanner.
 * @param {(filename: string) => string | undefined} read
 * @param {(specifier: string, importer: string) => string | undefined} resolve
 */
export function playwrightFixtureResolver(read, resolve) {
  /** @type {Map<string, Map<string, boolean>>} */
  const cache = new Map()
  /** @param {string} importer @param {string} specifier @param {string} exportName @param {boolean} [requireStandardPage] */
  return (importer, specifier, exportName, requireStandardPage = false) => {
    if (!specifier.startsWith('.')) return false
    const filename = resolve(specifier, importer)
    if (!filename) return false
    let names = cache.get(filename)
    if (!names) {
      const text = read(filename)
      names = text?.includes('playwright/test')
        ? fixtureExports(ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true))
        : new Map()
      cache.set(filename, names)
    }
    return requireStandardPage ? names.get(exportName) === true : names.has(exportName)
  }
}
