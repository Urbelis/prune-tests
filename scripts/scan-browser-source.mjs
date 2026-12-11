import ts from 'typescript'
import { attr, identifier, jsxTag, literal, unwrap } from './trace-client-jsx.mjs'

export const callable = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) ||
  ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) ? node : undefined
export const body = node => node?.body && (ts.isBlock(node.body) ? node.body.statements : [node.body]) || []
export function property(node, key) {
  if (!node || !ts.isObjectLiteralExpression(node)) return
  const entry = node.properties.find(p =>
    (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (identifier(p.name) ?? literal(p.name)) === key)
  if (entry && ts.isPropertyAssignment(entry)) return entry.initializer
  if (entry && ts.isShorthandPropertyAssignment(entry) && !entry.objectAssignmentInitializer) return entry.name
}
export const renderId = node => literal(attr(node, 'testId') ?? attr(node, 'data-testid'))
export function idTemplate(node) {
  const expression = attr(node, 'testId') ?? attr(node, 'data-testid')
  if (!expression || !ts.isTemplateExpression(expression) || expression.templateSpans.length !== 1) return
  const [span] = expression.templateSpans
  if (!expression.head.text && !span.literal.text) return
  return { prefix: expression.head.text, suffix: span.literal.text, input: span.expression }
}
export const ref = node => {
  const source = node.getSourceFile()
  return { path: source.fileName, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 }
}
export function within(node, predicate, skipFunctions = false) {
  const results = []
  function visit(part) {
    if (predicate(part)) results.push(part)
    if (part !== node && skipFunctions && ts.isFunctionLike(part)) return
    ts.forEachChild(part, visit)
  }
  if (node) visit(node)
  return results
}

export function callOf(node) {
  node = unwrap(node)
  if (!node || !ts.isCallExpression(node) || node.flags & ts.NodeFlags.OptionalChain) return
  const member = ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined
  const name = identifier(member?.name ?? node.expression)
  if (name) return { node, name, owner: member?.expression, args: node.arguments }
}

/** @param {(value: ts.Expression | undefined) => unknown} [evaluate]
 * @param {(value: ts.Expression | undefined) => boolean} [synchronous]
 * @param {(left: ts.Expression | undefined, right: ts.Expression | undefined) => boolean} [sameDestination]
 */
export function executed(node, isStep, visit, evaluate = () => undefined, synchronous = () => false, sameDestination = () => true) {
  // Only visit operations whose promise is awaited or returned by this scope.
  for (const statement of body(node)) {
    if (ts.isIfStatement(statement)) {
      const test = evaluate(statement.expression)
      if (typeof test === 'boolean') {
        const branch = test ? statement.thenStatement : statement.elseStatement
        if (branch) {
          const quit = executed({ body: branch }, isStep, visit, evaluate, synchronous, sameDestination)
          if (quit) return true
        }
        continue
      }
      if (!statement.elseStatement) continue
      const branches = [statement.thenStatement, statement.elseStatement].map(branch => {
        const stmt = ts.isBlock(branch) && branch.statements.length === 1 ? branch.statements[0] : branch
        const expression = ts.isExpressionStatement(stmt) && stmt.expression
        return expression && ts.isAwaitExpression(expression) ? callOf(expression.expression) : undefined
      })
      const [first, second] = branches
      if (first?.name === 'goto' && second?.name === 'goto' && first.owner?.getText() === second.owner?.getText() &&
          sameDestination(first.args[0], second.args[0])) visit(first)
      continue
    }
    const expression = ts.isExpressionStatement(statement) || ts.isReturnStatement(statement)
      ? statement.expression : statement
    const awaited = expression && ts.isAwaitExpression(expression)
    const initializers = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.map(d => d.initializer).filter(e => e && ts.isAwaitExpression(e))
      : awaited || ts.isReturnStatement(statement) || statement === node.body || synchronous(expression) ? [expression] : []
    for (const expr of initializers) {
      const call = callOf(expr && ts.isAwaitExpression(expr) ? expr.expression : expr)
      if (!call) continue
      if (isStep(call)) {
        const step = callable(call.args[1])
        if (step) executed(step, isStep, visit, evaluate, synchronous, sameDestination)
      } else visit(call)
    }
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true
  }
}

export function browserSource(read, resolve, guard, importers = () => []) {
  const sources = new Map(), bindings = new WeakMap(), selectors = new Map(), templates = new Map()
  function source(path) {
    if (sources.has(path)) return sources.get(path)
    guard()
    const text = path && read(path)
    const ast = text === undefined ? undefined : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
    const valid = ast && !('parseDiagnostics' in ast && Array.isArray(ast.parseDiagnostics) && ast.parseDiagnostics.length) ? ast : undefined
    sources.set(path, valid)
    return valid
  }
  function target(node, specifier) {
    const path = resolve(specifier, node.getSourceFile().fileName)
    return path && source(path)
  }
  function top(ast) {
    if (bindings.has(ast)) return bindings.get(ast)
    const values = new Map(), exports = new Map(), imports = new Map(), stars = []
    for (const statement of ast.statements) {
      const exported = statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
      const isDefault = statement.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)
      if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) ||
          ts.isEnumDeclaration(statement) && !statement.modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) {
        const name = identifier(statement.name)
        if (name) values.set(name, statement)
        if (exported) exports.set(isDefault ? 'default' : name, statement)
      }
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          const name = identifier(decl.name)
          if (!name) continue
          const value = statement.declarationList.flags & ts.NodeFlags.Const ? unwrap(decl.initializer) : undefined
          values.set(name, value)
          if (exported) exports.set(name, value)
        }
      }
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) exports.set('default', statement.expression)
      if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        const module = literal(statement.moduleSpecifier)
        if (!statement.exportClause && module) stars.push(module)
        if (statement.exportClause && ts.isNamedExports(statement.exportClause))
          for (const item of statement.exportClause.elements.filter(item => !item.isTypeOnly))
            exports.set(item.name.text, { module, name: (item.propertyName ?? item.name).text })
      }
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue
      const module = literal(statement.moduleSpecifier), clause = statement.importClause
      if (clause?.name) imports.set(clause.name.text, { module, name: 'default' })
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
        for (const item of clause.namedBindings.elements.filter(item => !item.isTypeOnly))
          imports.set(item.name.text, { module, name: (item.propertyName ?? item.name).text })
    }
    const result = { values, exports, imports, stars }
    bindings.set(ast, result)
    return result
  }
  function exposed(ast, name, depth) {
    if (!ast || depth <= 0) return
    const { exports, stars } = top(ast)
    const entry = exports.get(name)
    if (entry?.kind !== undefined) return ts.isIdentifier(entry) ? value(entry, depth - 1) : entry
    if (entry) return entry.module
      ? exposed(target(ast, entry.module), entry.name, depth - 1)
      : global(ast, entry.name, depth - 1)
    if (name === 'default') return
    const matches = new Set(stars.map(module => exposed(target(ast, module), name, depth - 1)).filter(Boolean))
    if (matches.size === 1) return [...matches][0]
  }
  function global(ast, name, depth) {
    const { values, imports } = top(ast), entry = imports.get(name)
    return entry ? exposed(target(ast, entry.module), entry.name, depth - 1) : values.get(name)
  }
  function value(node, depth = 8, followProperty = true) {
    node = unwrap(node)
    if (!node || depth <= 0) return
    if (ts.isPropertyAccessExpression(node)) {
      if (!followProperty) return node
      const owner = value(node.expression, depth - 1)
      const field = owner && ts.isEnumDeclaration(owner)
        ? owner.members.find(member => (identifier(member.name) ?? literal(member.name)) === node.name.text)?.initializer
        : property(owner, node.name.text)
      return field && value(field, depth - 1)
    }
    if (!ts.isIdentifier(node)) return node
    const name = node.text
    for (let scope = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
      if (ts.isFunctionLike(scope) && scope.parameters.some(p => within(p.name, n => identifier(n) === name).length)) return
      if (!ts.isBlock(scope)) continue
      for (const stmt of scope.statements) {
        if (ts.isFunctionDeclaration(stmt) && identifier(stmt.name) === name) return stmt
        if (!ts.isVariableStatement(stmt)) continue
        for (const decl of stmt.declarationList.declarations) {
          if (identifier(decl.name) !== name) continue
          if (decl.end > node.pos || !(stmt.declarationList.flags & ts.NodeFlags.Const)) return
          return value(decl.initializer, depth - 1, followProperty)
        }
      }
    }
    const found = global(node.getSourceFile(), name, depth)
    return identifier(found) ? value(found, depth - 1, followProperty) : found
  }
  function fixtureClasses(node) {
    const fixture = new Map()
    const playwright = new Set(['@playwright/test', 'playwright/test'])
    function extend(expression, depth = 10) {
      if (!expression || depth <= 0) return false
      const call = callOf(expression)
      if (call?.name === 'extend' && call.owner && extend(call.owner, depth - 1)) {
        const config = value(call.args[0])
        if (!config || !ts.isObjectLiteralExpression(config)) return false
        for (const entry of config.properties) {
          if (ts.isSpreadAssignment(entry) || ts.isComputedPropertyName(entry.name)) return false
          const fn = callable(ts.isPropertyAssignment(entry) ? entry.initializer : entry)
          const key = identifier(entry.name) ?? literal(entry.name)
          if (typeof key !== 'string') continue
          const use = identifier(fn?.parameters[1]?.name)
          const instances = body(fn).map(statement => {
            if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression)) return
            const call = callOf(statement.expression.expression)
            const instance = use && call?.name === use && !call.owner && value(call.args[0])
            if (instance && ts.isNewExpression(instance)) {
              const type = value(instance.expression)
              if (type && ts.isClassDeclaration(type)) return type
            }
          }).filter(Boolean)
          if (key === 'page' && use && !fixture.has(key)) {
            const dependency = fn?.parameters[0]?.name
            const alias = dependency && ts.isObjectBindingPattern(dependency) && dependency.elements.find(part =>
              identifier(part.propertyName ?? part.name) === 'page' && !part.initializer)
            const calls = within(fn?.body, ts.isCallExpression).map(callOf).filter(call => call?.name === use && !call.owner)
            if (alias && calls.length && calls.every(call => identifier(call.args[0]) === identifier(alias.name))) continue
          }
          fixture.set(key, instances.length === 1 ? instances[0] : undefined)
        }
        return true
      }
      const name = identifier(expression), binding = name && top(expression.getSourceFile()).imports.get(name)
      if (binding?.name === 'test' && playwright.has(binding.module)) return true
      const definition = name && value(expression)
      return Boolean(definition && definition !== expression && extend(definition, depth - 1))
    }
    let entry = node.expression
    while (ts.isPropertyAccessExpression(entry) || ts.isCallExpression(entry)) entry = entry.expression
    return extend(entry) ? fixture : undefined
  }
  function isExpect(node, name) {
    const binding = top(node.getSourceFile()).imports.get(name)
    if (binding?.name !== 'expect') return false
    if (['@playwright/test', 'playwright/test'].includes(binding.module)) return true
    const exported = target(node, binding.module)
    return Boolean(exported?.statements.some(stmt => ts.isExportDeclaration(stmt) && !stmt.isTypeOnly &&
      ['@playwright/test', 'playwright/test'].some(module => module === literal(stmt.moduleSpecifier)) &&
      stmt.exportClause && ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.some(e =>
        !e.isTypeOnly && e.name.text === 'expect' && (e.propertyName ?? e.name).text === 'expect')))
  }
  const callers = new WeakMap()
  function jsxCallers(component) {
    guard()
    if (!callers.has(component)) {
      const files = new Set([component.getSourceFile().fileName])
      const name = identifier(component.name ?? component.parent?.name)
      for (let depth = 0, frontier = [...files]; depth < 4 && frontier.length; depth++) {
        const next = new Set(frontier.flatMap(importers).filter(path => !files.has(path) &&
          (!name || read(path)?.includes(name))))
        if (files.size + next.size > 64) break
        next.forEach(path => files.add(path))
        frontier = [...next]
      }
      const hits = [...files].filter(path => /\.[jt]sx$/i.test(path)).flatMap(path =>
        within(source(path), jsxTag).filter(node => value(node.tagName) === component))
      callers.set(component, hits)
    }
    return callers.get(component)
  }
  function renderIds(ast) {
    if (!/\.[jt]sx$/i.test(ast.fileName) || !/(?:testId|data-testid)\s*=/.test(ast.text)) return
    for (const tag of within(ast, jsxTag)) {
      const id = renderId(tag)
      const template = typeof id !== 'string' && idTemplate(tag)
      if (typeof id !== 'string' && !template) continue
      const entries = template ? templates : selectors
      const key = template ? JSON.stringify([template.prefix, template.suffix]) : id
      if (!entries.has(key)) entries.set(key, [])
      entries.get(key).push(ref(tag))
    }
  }
  function renderedElements(id) {
    return (selectors.get(id) ?? []).flatMap(location =>
      within(source(location.path), jsxTag).filter(node => renderId(node) === id && ref(node).line === location.line))
  }
  function renderedTemplates(prefix, suffix) {
    return (templates.get(JSON.stringify([prefix, suffix])) ?? []).flatMap(location =>
      within(source(location.path), jsxTag).filter(node => {
        const template = idTemplate(node)
        return template?.prefix === prefix && template.suffix === suffix && ref(node).line === location.line
      }))
  }
  return { source, value, fixtureClasses, renderIds, selectors, renderedElements, renderedTemplates, jsxCallers, isExpect }
}
