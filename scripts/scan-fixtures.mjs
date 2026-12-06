import ts from 'typescript'
import { preservesPageFixture } from './scan-warnings.mjs'

/** Find exports bound to Playwright's test function or an extension declared in this module.
 * @param {ts.SourceFile} source
 */
function fixtureExports(source) {
  /** @type {Map<string, boolean>} */
  const tests = new Map()
  /** @type {Map<string, boolean>} */
  const exports = new Map()
  if ('parseDiagnostics' in source && Array.isArray(source.parseDiagnostics) && source.parseDiagnostics.length) return exports
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue
    if (!['@playwright/test', 'playwright/test'].includes(statement.moduleSpecifier.text)) continue
    const clause = statement.importClause
    if (!clause || clause.isTypeOnly) continue
    if (clause.name) tests.set(clause.name.text, true)
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const item of clause.namedBindings.elements) {
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === 'test') tests.set(item.name.text, true)
      }
    }
  }
  if (!tests.size) return exports

  /** @param {ts.Expression} expr */
  function inheritedPage(expr) {
    if (ts.isIdentifier(expr)) return tests.get(expr.text)
    if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) return
    const { expression: base, name } = expr.expression
    if (name.text === 'extend' && ts.isIdentifier(base) && expr.arguments.length === 1) {
      const parentPage = tests.get(base.text)
      return parentPage && preservesPageFixture(expr.arguments[0])
    }
  }

  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const item of statement.declarationList.declarations) {
      if (!ts.isIdentifier(item.name) || !item.initializer) continue
      const standard = inheritedPage(item.initializer)
      if (standard === undefined) continue
      tests.set(item.name.text, standard)
      if (statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) exports.set(item.name.text, standard)
    }
  }
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const standard = inheritedPage(statement.expression)
      if (standard !== undefined) exports.set('default', standard)
    }
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || statement.isTypeOnly) continue
    if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const item of statement.exportClause.elements) {
        const local = (item.propertyName ?? item.name).text
        const standard = tests.get(local)
        if (!item.isTypeOnly && standard !== undefined) exports.set(item.name.text, standard)
      }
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
        ? fixtureExports(ts.createSourceFile(filename, text, ts.ScriptTarget.Latest))
        : new Map()
      cache.set(filename, names)
    }
    return requireStandardPage ? names.get(exportName) === true : names.has(exportName)
  }
}
