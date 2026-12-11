import { createHash } from 'node:crypto'
import ts from 'typescript'
import { e2eReview } from './scan-e2e.mjs'
import { blocksComponentReview, clientInteractions, layerReviews } from './scan-layer-review.mjs'
import { layerFacts, layerImports } from './scan-layers.mjs'
import { navigationFacts, navigationHelpers } from './scan-navigation.mjs'

const testNames = ['it', 'test', 'fit', 'xit', 'xtest', 'specify']
const suiteNames = ['describe', 'suite', 'fdescribe', 'xdescribe']
const modifiers = new Set([
  'only',
  'skip',
  'fixme',
  'todo',
  'each',
  'concurrent',
  'serial',
  'fails',
  'failing',
])
const isFunction = (node) =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)
const literal = (node) =>
  ts.isStringLiteralLike(node) ||
  ts.isNumericLiteral(node) ||
  [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)

function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
  )
    node = node.expression
  return node
}

function callChain(node) {
  const members = []
  let calls = 0
  node = unwrap(node)
  while (true) {
    if (ts.isCallExpression(node)) {
      calls++
      node = node.expression
    } else if (ts.isTaggedTemplateExpression(node)) {
      node = node.tag
    } else if (ts.isPropertyAccessExpression(node)) {
      members.unshift(node.name.text)
      node = node.expression
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      members.unshift(node.argumentExpression.text)
      node = node.expression
    } else break
    node = unwrap(node)
  }
  return ts.isIdentifier(node) ? { name: node.text, members, calls } : null
}

// Hash syntax, including identifiers, operators, literal values, and child order.
// A trailing semicolon, a comment, or another quote style has no effect.
export function syntaxHash(source) {
  const hashes = new WeakMap()
  function hash(node) {
    if (hashes.has(node)) return hashes.get(node)
    let value
    if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
      // The parser keeps skipped array elements and excludes trailing separators.
      value = node.elements.map(hash)
    } else {
      const children = node.getChildren(source).filter((child) => child.kind !== ts.SyntaxKind.SemicolonToken)
      value = children.length ? children.map(hash) : (node.text ?? node.getText(source))
    }
    const result = createHash('sha256')
      .update(JSON.stringify([node.kind, value]))
      .digest('hex')
    hashes.set(node, result)
    return result
  }
  return hash
}

function expressionText(node, source) {
  return ts.isStringLiteralLike(node) ? node.text : node.getText(source)
}

function runtimeModule(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!node.moduleSpecifier || !ts.isStringLiteralLike(node.moduleSpecifier)) return
    const clause = node.importClause
    const elements = clause?.namedBindings?.elements ?? node.exportClause?.elements
    if (
      node.isTypeOnly ||
      clause?.isTypeOnly ||
      (!clause?.name && elements?.length && elements.every((element) => element.isTypeOnly))
    )
      return
    return node.moduleSpecifier.text
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require' &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0])
  )
    return node.arguments[0].text
}

export function parseSource(filename, text, deadline) {
  let totalBodyBytes = 0
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true)
  const errors = source.parseDiagnostics.map((d) => ({
    line: source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1,
    code: d.code,
  }))
  if (errors.length) return { cases: [], imports: [], namedImports: new Map(), navigationHelpers: [], errors }
  const hash = syntaxHash(source)
  const layerBindings = layerImports(source)
  const e2e = [...layerBindings.values()].some(binding => binding.module === 'e2e' && binding.name === 'test')
    ? e2eReview(source) : undefined
  const browserTest = (name) => {
    const binding = layerBindings.get(name)
    return ['test', 'default'].includes(binding?.name) &&
      ['@playwright/test', 'playwright/test'].includes(binding.module)
  }
  const excludedComponentScopes = new Set()
  const tests = new Set(testNames),
    suites = new Set(suiteNames)
  const expectations = new Set(['expect']),
    assertions = new Set(['assert'])
  const names = [tests, suites, expectations, assertions]
  const globalBindings = new Map()
  const functions = new Map(),
    imports = new Set(),
    namedImports = new Map(),
    cases = []
  const line = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1

  function collect(node) {
    if (node.name && ts.isIdentifier(node.name) && testNames.includes(node.name.text) &&
        (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
         ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) ||
         ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isImportClause(node))) {
      const firstScope = ts.isFunctionExpression(node) ? node : node.parent
      const variable = ts.isBindingElement(node)
        ? ts.findAncestor(node.parent, ancestor => ts.isVariableDeclaration(ancestor) || ts.isParameter(ancestor))
        : node
      const hoisted = variable && ts.isVariableDeclaration(variable) &&
        ts.isVariableDeclarationList(variable.parent) && !(variable.parent.flags & ts.NodeFlags.BlockScoped)
      const scope = ts.findAncestor(firstScope, ancestor => ts.isSourceFile(ancestor) ||
        ts.isFunctionLike(ancestor) || (!hoisted && ts.isBlock(ancestor)))
      if (!globalBindings.has(scope)) globalBindings.set(scope, new Set())
      globalBindings.get(scope).add(node.name.text)
    }
    const module = runtimeModule(node)
    if (module) imports.add(module)
    if (e2e && ts.isCallExpression(node)) e2e.registerHook(node)
    if (ts.isCallExpression(node) && blocksComponentReview(node, browserTest)) {
      excludedComponentScopes.add(ts.findAncestor(node, scope => isFunction(scope) || ts.isSourceFile(scope)))
    }
    if (
      ts.isImportDeclaration(node) &&
      /^(?:node:)?assert(?:\/strict)?$/.test(module ?? '') &&
      node.importClause?.name
    )
      assertions.add(node.importClause.name.text)
    const bindings = ts.isImportDeclaration(node) && node.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        const original = (binding.propertyName ?? binding.name).text
        if (module && !binding.isTypeOnly) namedImports.set(binding.name.text, { module, original })
        for (const group of names) if (group.has(original)) group.add(binding.name.text)
      }
    }
    const fn = ts.isFunctionDeclaration(node)
      ? node
      : ts.isVariableDeclaration(node) && node.initializer && isFunction(node.initializer)
        ? node.initializer
        : null
    if (fn?.body && node.name && ts.isIdentifier(node.name)) {
      const name = node.name.text
      functions.set(name, functions.has(name) ? null : fn)
    }
    ts.forEachChild(node, collect)
  }
  collect(source)

  function site(node) {
    if (!ts.isCallExpression(node) || node.arguments.length === 0) return
    const chain = callChain(node.expression)
    if (!chain || !tests.has(chain.name) || !chain.members.every((part) => modifiers.has(part))) return
    if (
      (ts.isCallExpression(node.parent) || ts.isPropertyAccessExpression(node.parent)) &&
      node.parent.expression === node
    )
      return // An inner call can build a parameterized declaration.
    const [title, ...args] = node.arguments
    let callbackIndex = -1,
      fn
    for (let i = args.length - 1; i >= 0; i--) {
      const arg = unwrap(args[i])
      const candidate = isFunction(arg) ? arg : ts.isIdentifier(arg) ? functions.get(arg.text) : null
      if (candidate?.body) {
        callbackIndex = i
        fn = candidate
        break
      }
    }
    if (
      !fn &&
      !(
        ts.isStringLiteralLike(title) &&
        (chain.members.includes('todo') || (args.length && ts.isIdentifier(args.at(-1))))
      )
    )
      return

    if (deadline !== undefined) {
      // A file can register the same large callback many times.
      if (fn) totalBodyBytes += fn.body.end - fn.body.pos
      if (totalBodyBytes > 1024 * 1024 || Date.now() > deadline)
        throw new RangeError('Scan exceeded its processing budget.')
    }
    const scope = [],
      contexts = []
    let eager = true,
      parameterized = chain.members.includes('each')
    let allowComponentReview = browserTest(chain.name) && !excludedComponentScopes.has(source)
    let inactive =
      ['xit', 'xtest'].includes(chain.name) ||
      chain.members.some((part) => ['skip', 'todo', 'fixme', 'fails', 'failing'].includes(part))
    for (let parent = node.parent; parent && parent !== source; parent = parent.parent) {
      if (ts.isBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent))
        contexts.push(parent.pos)
      if (ts.isForOfStatement(parent) || ts.isForInStatement(parent) || ts.isForStatement(parent)) {
        parameterized = true
        contexts.push(parent.pos)
      }
      if (
        ts.isIfStatement(parent) ||
        ts.isConditionalExpression(parent) ||
        ts.isBinaryExpression(parent)
      ) {
        contexts.push(parent.pos)
        eager = false
      }
      if (!ts.isFunctionLike(parent)) continue
      if (excludedComponentScopes.has(parent)) allowComponentReview = false
      const caller = parent.parent
      const registration = ts.isCallExpression(caller) ? callChain(caller.expression) : null
      if (registration && (suites.has(registration.name) || registration.members.includes('describe'))) {
        const label = caller.arguments[0]
        scope.unshift(label ? expressionText(label, source) : '')
        parameterized ||= registration.members.includes('each')
        inactive ||=
          registration.name === 'xdescribe' ||
          registration.members.some((p) => ['skip', 'fixme'].includes(p))
      } else if (registration && ['forEach', 'map'].includes(registration.members.at(-1))) {
        parameterized = true
      } else {
        eager = false
      }
      contexts.push(parent.pos)
    }

    const statements = !fn ? [] : ts.isBlock(fn.body) ? [...fn.body.statements] : [fn.body]
    const matchers = [],
      calls = new Map()
    function inspect(part) {
      if (ts.isCallExpression(part)) {
        const c = callChain(part)
        if (c && ((expectations.has(c.name) && c.calls >= 2) || assertions.has(c.name))) {
          matchers.push(hash(part))
          return
        }
        if (c && c.calls === 1 && part.arguments.some(literal)) {
          const key = [c.name, ...c.members].join('.')
          if (!calls.has(key)) calls.set(key, new Set())
          calls.get(key).add(JSON.stringify(part.arguments.map(hash)))
        }
      }
      ts.forEachChild(part, inspect)
    }
    if (fn) inspect(fn.body)
    const variedCalls = [...calls]
      .filter(([, values]) => values.size > 1)
      .map(([call, values]) => ({ call, variants: values.size }))
      .sort((a, b) => b.variants - a.variants || a.call.localeCompare(b.call))
    const context = JSON.stringify([
      contexts,
      hash(node.expression),
      args.filter((_, i) => i !== callbackIndex).map(hash),
      fn?.parameters.map(hash),
      fn?.modifiers?.map(hash) ?? [],
    ])
    const e2eTest = e2e?.isTest(node.expression) ?? false
    const interactions = []
    if (fn && !inactive && eager) {
      if (e2eTest && !parameterized) interactions.push(...e2e.interactions(node, fn))
      else if (allowComponentReview) interactions.push(...clientInteractions(fn, expectations, tests, source))
    }
    cases.push({
      e2eTest,
      globalLiteral: ts.isStringLiteralLike(title) && testNames.includes(chain.name) &&
        !ts.findAncestor(node, ancestor => globalBindings.get(ancestor)?.has(chain.name)),
      title: expressionText(title, source),
      line: line(node.getStart(source)),
      end: line(node.end),
      scope,
      parameterized,
      inactive,
      eager,
      resolved: Boolean(fn),
      context,
      statements: statements.map(hash),
      assertions: matchers,
      variedCalls,
      layerReviews: fn && !inactive && eager ? layerReviews(fn, layerBindings, expectations, tests, source) : [],
      interactions,
      placement: fn && !inactive && eager ? { registration: node, fn } : undefined,
      layerFacts: fn && !inactive && eager && !parameterized ? layerFacts(fn, layerBindings, expectations, tests, source) : [],
      navigation: fn && !inactive && eager ? navigationFacts(fn.body, expectations, tests, source) : undefined,
    })
  }
  function visit(node) {
    site(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { source, cases, imports: [...imports], namedImports, navigationHelpers: navigationHelpers(source, expectations, tests), errors }
}
