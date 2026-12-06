import ts from 'typescript'
import { syntaxHash } from './scan-source.mjs'

const unknown = Symbol('unresolved')
const syntax = (name, text) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
const line = (source, pos) => source.getLineAndCharacterOfPosition(pos).line + 1
const ref = (source, node) => ({
  path: source.fileName,
  line: line(source, node.getStart(source)),
  end: line(source, node.end),
})

function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
  )
    node = node.expression
  return node
}

function expression(text) {
  if (typeof text !== 'string') return
  const source = syntax('expression.ts', 'const value = (' + text + ');')
  if (!source.parseDiagnostics.length)
    return unwrap(source.statements[0]?.declarationList?.declarations[0]?.initializer)
}

function scalar(node) {
  node = unwrap(node)
  if (!node) return unknown
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (node.kind === ts.SyntaxKind.NullKeyword) return null
  return unknown
}

function networkMatch(text) {
  const predicate = expression(text)
  if (!predicate || !(ts.isArrowFunction(predicate) || ts.isFunctionExpression(predicate))) return
  const name = predicate.parameters[0]?.name
  if (!name || !ts.isIdentifier(name)) return
  const body = unwrap(
    ts.isBlock(predicate.body) &&
      predicate.body.statements.length === 1 &&
      ts.isReturnStatement(predicate.body.statements[0])
      ? predicate.body.statements[0].expression
      : predicate.body
  )
  if (
    !body ||
    !ts.isBinaryExpression(body) ||
    body.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
  )
    return
  const methodCall = (node, key) =>
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === key &&
    node.arguments.length === 0
      ? node.expression.expression
      : undefined
  const parameter = (node) => node && ts.isIdentifier(node) && node.text === name.text
  let method, route
  for (const piece of [unwrap(body.left), unwrap(body.right)]) {
    if (ts.isBinaryExpression(piece) && piece.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      const holder = methodCall(piece.left, 'method')
      if (holder && parameter(methodCall(holder, 'request'))) method = scalar(piece.right)
      if (parameter(methodCall(piece.left, 'url'))) route = scalar(piece.right)
    } else if (
      ts.isCallExpression(piece) &&
      ts.isPropertyAccessExpression(piece.expression) &&
      piece.expression.name.text === 'includes' &&
      parameter(methodCall(piece.expression.expression, 'url')) &&
      piece.arguments.length === 1
    )
      route = scalar(piece.arguments[0])
  }
  if (
    typeof method === 'string' &&
    /^[A-Z]+$/.test(method) &&
    typeof route === 'string' &&
    route.startsWith('/') &&
    !/[?#*]/.test(route)
  )
    return { method, route }
}

function compatibleRoute(pattern, route) {
  const raw = scalar(expression(pattern))
  if (typeof raw !== 'string') return false
  const path = raw.replace(/^\*\*(?=\/)/, '')
  return path.startsWith('/') && !/[*?#[\]{}]/.test(path) && path.endsWith(route)
}

function declaredNames(source, name) {
  return collect(
    source,
    (n) =>
      ts.isIdentifier(n) &&
      n.text === name &&
      n.parent.name === n &&
      (ts.isVariableDeclaration(n.parent) ||
        ts.isParameter(n.parent) ||
        ts.isBindingElement(n.parent) ||
        ts.isImportSpecifier(n.parent) ||
        ts.isImportClause(n.parent) ||
        ts.isNamespaceImport(n.parent) ||
        ts.isFunctionDeclaration(n.parent) ||
        ts.isClassDeclaration(n.parent))
  )
}

// Resolve only literal scalar leaves of plain objects and named constants. Run no project code.
function fixtureLeaf(node, keys, source, sources, visited = new Set()) {
  node = unwrap(node)
  if (!node) return
  if (ts.isIdentifier(node)) {
    if (declaredNames(source, node.text).length !== 1) return
    const id = JSON.stringify([source.fileName, node.text])
    if (visited.has(id)) return
    visited.add(id)
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
        const d = statement.declarationList.declarations.find(
          (d) => ts.isIdentifier(d.name) && d.name.text === node.text
        )
        if (d) return fixtureLeaf(d.initializer, keys, source, sources, visited)
      }
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue
      const names = statement.importClause?.namedBindings
      const binding =
        names &&
        ts.isNamedImports(names) &&
        names.elements.find((e) => e.name.text === node.text && !e.isTypeOnly)
      if (!binding) continue
      const target = sources.resolve(statement.moduleSpecifier.text, source.fileName)
      if (!target) return
      const imported = sources.read(target)
      const name = (binding.propertyName ?? binding.name).text
      for (const declaration of imported.statements) {
        if (
          !ts.isVariableStatement(declaration) ||
          !(declaration.declarationList.flags & ts.NodeFlags.Const) ||
          !declaration.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        )
          continue
        const d = declaration.declarationList.declarations.find(
          (d) => ts.isIdentifier(d.name) && d.name.text === name
        )
        if (d) return fixtureLeaf(d.initializer, keys, imported, sources, visited)
      }
      return
    }
    return
  }
  if (!keys.length) {
    const value = scalar(node)
    if (value !== unknown) return { value, ...ref(source, node) }
    return
  }
  if (
    !ts.isObjectLiteralExpression(node) ||
    node.properties.some(
      (p) => !ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))
    )
  )
    return
  const props = node.properties.filter((p) => p.name.text === keys[0])
  if (props.length === 1) return fixtureLeaf(props[0].initializer, keys.slice(1), source, sources, visited)
}

function findNode(source, location, predicate) {
  let found
  function visit(node) {
    if (line(source, node.end) < location.line || line(source, node.getStart(source)) > location.end) return
    if (
      line(source, node.getStart(source)) === location.line &&
      line(source, node.end) === location.end &&
      predicate(node)
    ) {
      found = found === undefined ? node : null
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function simpleComparison(source, assertion) {
  return findNode(source, assertion, (statement) => {
    if (!ts.isExpressionStatement(statement)) return false
    const expr = unwrap(statement.expression)
    const matcher = expr && ts.isAwaitExpression(expr) ? unwrap(expr.expression) : expr
    if (
      !matcher ||
      !ts.isCallExpression(matcher) ||
      !ts.isPropertyAccessExpression(matcher.expression) ||
      matcher.expression.name.text !== assertion.matcher ||
      matcher.arguments.length !== 1 ||
      scalar(matcher.arguments[0]) === unknown
    )
      return false
    const expect = matcher.expression.expression
    if (
      !ts.isCallExpression(expect) ||
      !ts.isIdentifier(expect.expression) ||
      expect.expression.text !== 'expect' ||
      expect.arguments.length < 1 ||
      expect.arguments.length > 2
    )
      return false
    if (expect.arguments[1] && !ts.isStringLiteralLike(expect.arguments[1])) return false
    const expected = assertion.fixture
      ? assertion.fixture.value
      : scalar(expression(assertion.matcherArguments[0]))
    return (
      Object.is(scalar(matcher.arguments[0]), expected) &&
      expect.arguments[0].getText(source) === assertion.subject
    )
  })
}

function stubLiteral(source, stub) {
  const call = findNode(
    source,
    stub,
    (node) =>
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'fulfill'
  )
  const options = call?.arguments[0]
  if (
    !options ||
    !ts.isObjectLiteralExpression(options) ||
    options.properties.some(
      (p) => !ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))
    )
  )
    return
  const values = new Map(options.properties.map((p) => [p.name.text, p.initializer]))
  if (values.size !== options.properties.length) return
  const body = unwrap(values.get('body'))
  const serialized =
    body &&
    ts.isCallExpression(body) &&
    ts.isPropertyAccessExpression(body.expression) &&
    ts.isIdentifier(body.expression.expression) &&
    body.expression.expression.text === 'JSON' &&
    body.expression.name.text === 'stringify' &&
    body.arguments.length === 1 &&
    !declaredNames(source, 'JSON').length
  if (values.has('json') && values.has('body')) return
  return {
    status: values.get('status'),
    body: values.get('json') ?? (serialized ? body.arguments[0] : undefined),
  }
}

export function sourceReader(read, resolve) {
  const cache = new Map()
  return {
    resolve,
    read(path) {
      if (!cache.has(path)) cache.set(path, syntax(path, read(path)))
      return cache.get(path)
    },
  }
}

export function editBoundary(row, sources, shared = false) {
  const obs = row.observation
  const { path, source, callSite } = row
  const scope = row.cases[0]
  const plan = {
    status: 'keep',
    mustKeep: [
      {
        path,
        line: scope.line,
        end: scope.end,
        operation: 'Keep the test and every caller action and assertion.',
      },
      { path, line: callSite.line, end: callSite.end, operation: 'Keep this call at its original point.' },
      {
        path: source,
        ...obs.observer,
        operation: 'Arm the same method and route observer before the navigation.',
      },
      { path: source, ...obs.trigger, operation: 'Keep the original navigation unconditionally.' },
      { path: source, ...obs.completion, operation: 'Await the armed observer after the navigation.' },
    ],
    permittedComparisons: [],
    optionalCleanup: [],
    provenance:
      'Independent fixture provenance is required. Confirm that this caller uses the cited helper and its observed response came from this fulfillment.',
  }
  if (shared)
    return {
      ...plan,
      reason:
        'Another detected call site uses this observer. Review every caller before removing a shared assertion.',
    }
  if (obs.form !== 'ordered-await')
    return { ...plan, reason: 'This edit boundary supports a separately armed and awaited response.' }
  const match = networkMatch(obs.observer.condition)
  if (obs.observer.api !== 'waitForResponse' || !match)
    return { ...plan, reason: 'Cannot isolate an explicit response method and URL predicate.' }
  const stubs = row.routeStubs.filter((s) => compatibleRoute(s.pattern, match.route))
  if (row.routeStubs.length !== 1 || stubs.length !== 1)
    return { ...plan, reason: 'Need one earlier literal route fulfillment compatible with the observed URL.' }
  const caller = sources.read(path)
  const helper = sources.read(source)
  const bindings = deadBindings(helper, obs)
  const supplied = stubLiteral(caller, stubs[0])
  if (supplied)
    for (const a of obs.resultAssertions) {
      if (
        !['toBe', 'toEqual', 'toStrictEqual'].includes(a.matcher) ||
        a.matcherArguments.length !== 1 ||
        !simpleComparison(helper, a)
      )
        continue
      const expected = scalar(expression(a.matcherArguments[0]))
      const name = a.subject.split('.')[0]
      if (
        expected === unknown ||
        ![...bindings.values()].some(
          (b) =>
            b.name === name &&
            (a.from === 'status' ? b.kind === 'unused result binding' : b.kind === 'unused parsed body')
        )
      )
        continue
      let leaf
      if (a.from === 'status' && /^[$\w]+\.status\(\)$/.test(a.subject))
        leaf = fixtureLeaf(supplied.status, [], caller, sources)
      if (a.from === 'body' && /^[$A-Z_a-z][$\w]*(?:\.[$A-Z_a-z][$\w]*)+$/.test(a.subject))
        leaf = fixtureLeaf(supplied.body, a.subject.split('.').slice(1), caller, sources)
      if (leaf && Object.is(leaf.value, expected))
        plan.permittedComparisons.push({
          path: source,
          line: a.line,
          end: a.end,
          subject: a.subject,
          matcher: a.matcher,
          fixture: leaf,
        })
    }
  if (plan.permittedComparisons.length)
    plan.optionalCleanup = [...bindings].map(([n, b]) => ({
      ...ref(helper, n),
      name: b.name,
      operation: b.replacement
        ? 'Drop the unused binding only. Keep the await.'
        : 'Remove only after every use is gone.',
    }))
  plan.status = plan.permittedComparisons.length ? 'bounded' : 'keep'
  plan.reason = plan.permittedComparisons.length
    ? 'Remove only selected comparisons listed here. Keep every other assertion and action. Only unused bindings for these comparisons may be cleaned up.'
    : 'No simple equality agrees with a resolved literal supplied by this route.'
  return plan
}

function collect(node, predicate) {
  const found = []
  function visit(n) {
    if (predicate(n)) found.push(n)
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

function deadBindings(before, observation) {
  const removable = new Map()
  const completion = findNode(before, observation.completion, ts.isVariableStatement)
  const result = completion?.declarationList.declarations[0]
  if (
    !result ||
    !ts.isIdentifier(result.name) ||
    completion.declarationList.declarations.length !== 1 ||
    !(completion.declarationList.flags & ts.NodeFlags.Const) ||
    !ts.isAwaitExpression(unwrap(result.initializer))
  )
    return removable
  removable.set(completion, {
    name: result.name.text,
    replacement: result.initializer,
    kind: 'unused result binding',
  })
  const block = completion.parent
  if (!ts.isBlock(block)) return removable
  const bodyDecls = []
  for (const statement of block.statements) {
    if (
      statement.pos < completion.end ||
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const) ||
      statement.declarationList.declarations.length !== 1
    )
      continue
    const d = statement.declarationList.declarations[0]
    const awaited = unwrap(d.initializer)
    const call = awaited && ts.isAwaitExpression(awaited) && unwrap(awaited.expression)
    if (
      !ts.isIdentifier(d.name) ||
      !call ||
      !ts.isCallExpression(call) ||
      call.arguments.length ||
      !ts.isPropertyAccessExpression(call.expression) ||
      call.expression.name.text !== 'json' ||
      !ts.isIdentifier(call.expression.expression) ||
      call.expression.expression.text !== result.name.text
    )
      continue
    removable.set(statement, { name: d.name.text, kind: 'unused parsed body' })
    bodyDecls.push(statement)
  }
  for (const statement of before.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.name) continue
    const names = statement.importClause?.namedBindings
    if (!names || !ts.isNamedImports(names) || names.elements.length !== 1) continue
    const name = names.elements[0].name.text
    const uses = collect(
      before,
      (n) => ts.isIdentifier(n) && n.text === name && (n.pos < statement.pos || n.pos >= statement.end)
    )
    if (
      uses.length &&
      uses.every(
        (n) =>
          ts.isTypeReferenceNode(n.parent) && bodyDecls.some((body) => n.pos >= body.pos && n.end <= body.end)
      )
    )
      removable.set(statement, { name, kind: 'unused type import' })
  }
  return removable
}

function compareEdit(before, after, permitted, bindings) {
  const leftHash = syntaxHash(before),
    rightHash = syntaxHash(after)
  const ignored = new Set([ts.SyntaxKind.SemicolonToken])
  const children = (node, source) => node.getChildren(source).filter((n) => !ignored.has(n.kind))
  function compare(a, b) {
    if (leftHash(a) === rightHash(b)) return []
    const cleanup = bindings.get(a)
    if (
      cleanup?.replacement &&
      ts.isExpressionStatement(b) &&
      leftHash(cleanup.replacement) === rightHash(b.expression)
    )
      return [a]
    if (a.kind !== b.kind) return
    const left = children(a, before),
      right = children(b, after)
    if (!left.length) return
    const removed = []
    let cursor = 0
    for (const child of left) {
      const match = cursor < right.length ? compare(child, right[cursor]) : undefined
      if (match) {
        removed.push(...match)
        cursor++
        continue
      }
      if (permitted.has(child) || (bindings.has(child) && !bindings.get(child).replacement)) {
        removed.push(child)
        continue
      }
      return
    }
    if (cursor === right.length) return removed
  }
  return compare(before, after)
}

export function validateSourceEdit(row, before, after, boundary) {
  const refuse = (reason) => ({ accepted: false, reason })
  if (boundary.status !== 'bounded') return refuse(boundary.reason)
  if (before.parseDiagnostics.length || after.parseDiagnostics.length)
    return refuse('The helper contains a syntax error.')
  const allowed = new Set(
    boundary.permittedComparisons.map((a) => simpleComparison(before, a)).filter(Boolean)
  )
  const bindings = deadBindings(before, row.observation)
  const removed = compareEdit(before, after, allowed, bindings)
  if (!removed) return refuse('An action, observer, await, other assertion, or unrelated syntax changed.')
  const comparisons = removed.filter((n) => allowed.has(n))
  if (!comparisons.length) return refuse('No permitted status or body comparison was removed.')
  for (const n of removed.filter((x) => bindings.has(x))) {
    const { name } = bindings.get(n)
    const scope = ts.isImportDeclaration(n) ? before : n.parent
    const used = collect(
      scope,
      (c) => ts.isIdentifier(c) && c.text === name && (ts.isImportDeclaration(n) || c.pos >= n.end)
    )
    if (used.some((x) => !removed.some((r) => r.pos <= x.pos && r.end >= x.end)))
      return refuse('A removed binding is still used: ' + name)
  }
  return {
    accepted: true,
    removedComparisons: comparisons.map((n) => ref(before, n)),
    cleanup: removed
      .filter((n) => bindings.has(n))
      .map((n) => ({ ...ref(before, n), kind: bindings.get(n).kind })),
    provenance: boundary.provenance,
  }
}
