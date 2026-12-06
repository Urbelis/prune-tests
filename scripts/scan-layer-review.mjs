import ts from 'typescript'

const prop = (node, name) =>
  node && ts.isObjectLiteralExpression(node)
    ? node.properties.find((p) => ts.isPropertyAssignment(p) && p.name.text === name)?.initializer
    : undefined
const literal = (node) =>
  node && ts.isStringLiteralLike(node) && node.text.length <= 512 ? node.text : undefined
const nameOf = (node) => (node && ts.isIdentifier(node) ? node.text : undefined)
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

function unwrap(node) {
  while (node && (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression
  return node
}

function method(node) {
  node = unwrap(node)
  if (!node || !ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
  return { owner: node.expression.expression, name: node.expression.name.text, args: node.arguments, node }
}

function bodyStatements(fn) {
  if (!fn?.body) return []
  return ts.isBlock(fn.body) ? fn.body.statements : [fn.body]
}

function expression(stmt) {
  return unwrap(ts.isExpressionStatement(stmt) || ts.isReturnStatement(stmt) ? stmt.expression : stmt)
}

function awaitedStatement(stmt) {
  return (
    ts.isReturnStatement(stmt) ||
    ts.isAwaitExpression(stmt) ||
    (ts.isExpressionStatement(stmt) && ts.isAwaitExpression(stmt.expression))
  )
}

function callback(node) {
  return node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) ? node : undefined
}

function matcher(call, expectations) {
  return call && ts.isCallExpression(call.owner) && expectations.has(nameOf(call.owner.expression))
    ? call.owner.arguments[0]
    : undefined
}

// Only follow direct statements and recognized callbacks. A registration in a branch or an
// assertion inside a helper does not establish that either one ran in this test.
function mockResponseReview(fn, statements, expectations, source) {
  const pattern = fn.parameters[0]?.name
  if (!pattern || !ts.isObjectBindingPattern(pattern)) return
  const fixtures = new Map(
    pattern.elements
      .filter((e) => ts.isIdentifier(e.name))
      .map((e) => [e.name.text, nameOf(e.propertyName ?? e.name)]),
  )
  const page = (name) => fixtures.get(name) === 'page'
  const responses = []
  let interacted = false
  for (const stmt of statements) {
    const call = method(expression(stmt))
    if (!call) continue
    if (page(nameOf(call.owner)) && call.name === 'route') {
      const route = literal(call.args[0]),
        handler = callback(call.args[1])
      if (
        !awaitedStatement(stmt) ||
        !route ||
        !handler ||
        bodyStatements(handler).length !== 1 ||
        responses.length
      )
        return
      const completion = bodyStatements(handler)[0]
      if (ts.isBlock(handler.body) && !awaitedStatement(completion)) return
      const action = method(expression(bodyStatements(handler)[0]))
      if (
        !action ||
        action.name !== 'fulfill' ||
        !nameOf(action.owner) ||
        nameOf(action.owner) !== nameOf(handler.parameters[0]?.name)
      )
        return
      const options = action.args[0],
        code = prop(options, 'status'),
        status = code && ts.isNumericLiteral(code) ? Number(code.text) : undefined
      const serialized = method(prop(options, 'body'))
      const payload =
        prop(options, 'json') ??
        (serialized?.name === 'stringify' && nameOf(serialized.owner) === 'JSON'
          ? serialized.args[0]
          : undefined)
      const empty = (node) =>
        node &&
        (node.kind === ts.SyntaxKind.NullKeyword ||
          (ts.isArrayLiteralExpression(node) && !node.elements.length) ||
          literal(node) === '')
      const emptyPayload =
        empty(payload) ||
        (payload &&
          ts.isObjectLiteralExpression(payload) &&
          payload.properties.length > 0 &&
          payload.properties.every((p) => ts.isPropertyAssignment(p) && empty(p.initializer)))
      if (!(status >= 400 && status < 600) && !emptyPayload) return
      responses.push({
        route,
        status,
        response: emptyPayload ? 'empty payload' : 'error status',
        setupLine: line(source, call.node),
      })
      continue
    }
    if (!responses.length) continue
    if (stmt !== statements.at(-1)) {
      // A call on a destructured page-object fixture, or directly on the browser page.
      if (
        awaitedStatement(stmt) &&
        fixtures.has(nameOf(call.owner)) &&
        /^(?:goto|open|fill|search|click|submit|visit|navigate)/i.test(call.name)
      )
        interacted = true
      if (
        awaitedStatement(stmt) &&
        method(call.owner) &&
        page(nameOf(method(call.owner).owner)) &&
        ['click', 'fill', 'press', 'selectOption'].includes(call.name)
      )
        interacted = true
      continue
    }
    const actual = method(matcher(call, expectations))
    const direct =
      call.name === 'toBeVisible' &&
      actual &&
      page(nameOf(actual.owner)) &&
      ['locator', 'getByText', 'getByRole', 'getByTestId'].includes(actual.name) &&
      literal(actual.args[0])
    const fixtureAssertion =
      !page(nameOf(call.owner)) &&
      fixtures.has(nameOf(call.owner)) &&
      /^assert\w*(?:Visible|Displayed|Shown)$/.test(call.name)
    if (!interacted || !awaitedStatement(stmt) || (!direct && !fixtureAssertion)) return
    return {
      fromLayer: 'e2e',
      toLayer: 'integration',
      reviewOnly: true,
      evidence: {
        pattern: 'mock-response-ui',
        ...responses[0],
        assertionLine: line(source, call.node),
        observation: direct ? `${actual.name}(${direct})` : call.name,
      },
      preserve: 'Keep browser coverage of navigation and visible behavior across the real boundary.',
      requirement:
        'Trace the rendered state to this response and exercise the real request adapter with the same response before moving the check.',
    }
  }
}

function propertyPath(node) {
  const parts = []
  while (ts.isPropertyAccessExpression(node) && parts.length < 6) {
    parts.unshift(node.name.text)
    node = node.expression
  }
  if (ts.isIdentifier(node)) return [node.text, ...parts]
}

function numeric(n, constants, depth = 0) {
  if (!n || depth > 4) return
  if (ts.isNumericLiteral(n)) return Number(n.text)
  if (ts.isIdentifier(n)) return constants.get(n.text)
  if (ts.isParenthesizedExpression(n)) return numeric(n.expression, constants, depth + 1)
  if (!ts.isBinaryExpression(n)) return
  const left = numeric(n.left, constants, depth + 1),
    right = numeric(n.right, constants, depth + 1)
  if (!Number.isFinite(left) || !Number.isFinite(right)) return
  switch (n.operatorToken.kind) {
    case ts.SyntaxKind.PlusToken:
      return left + right
    case ts.SyntaxKind.MinusToken:
      return left - right
    case ts.SyntaxKind.AsteriskToken:
      return left * right
    case ts.SyntaxKind.SlashToken:
      return left / right
  }
}

function repeatedNumericReview(fn, statements, source) {
  const param = fn.parameters[0]?.name
  if (!param || !ts.isObjectBindingPattern(param)) return
  const fixtures = new Set(param.elements.map((e) => nameOf(e.name)).filter(Boolean))
  const previous = new Map(),
    interactions = new Map(),
    constants = new Map()
  // Only fold plain numeric constants. Do not execute code or load configuration.
  const addConstants = (stmt) => {
    if (!ts.isVariableStatement(stmt)) return
    for (const d of stmt.declarationList.declarations)
      if (ts.isIdentifier(d.name)) {
        constants.delete(d.name.text)
        if (
          stmt.declarationList.flags & ts.NodeFlags.Const &&
          d.initializer &&
          ts.isNumericLiteral(d.initializer)
        )
          constants.set(d.name.text, Number(d.initializer.text))
      }
  }
  if (source.statements.length < 200) for (const stmt of source.statements) addConstants(stmt)
  for (const f of fixtures) constants.delete(f)
  for (const stmt of statements) {
    addConstants(stmt)
    if (!awaitedStatement(stmt)) continue
    const call = method(expression(stmt)),
      path = call && propertyPath(call.owner)
    if (!path || !fixtures.has(path[0])) continue
    if (/^(?:click|fill|select|press|type)(?:[A-Z]|$)/.test(call.name))
      interactions.set(path[0], line(source, call.node))
    if (!/^assert[A-Z]/.test(call.name) || call.args.length !== 2 || !ts.isBinaryExpression(call.args[0]))
      continue
    const values = call.args.map((arg) => numeric(arg, constants))
    if (!values.every(Number.isFinite) || values[0] === values[1]) continue
    const operation = [...path, call.name].join('.'),
      assertionLine = line(source, call.node)
    const row = { calculatedExpectation: values[0], otherExpectation: values[1], assertionLine }
    const prior = previous.get(operation),
      actionLine = interactions.get(path[0])
    if (
      prior &&
      actionLine > prior.assertionLine &&
      actionLine < assertionLine &&
      prior.calculatedExpectation !== values[0] &&
      prior.otherExpectation !== values[1]
    ) {
      return {
        fromLayer: 'e2e',
        toLayer: 'unit',
        reviewOnly: true,
        evidence: {
          pattern: 'repeated-numeric-rule',
          operation,
          setupLine: actionLine,
          assertionLine,
          examples: [prior, row],
        },
        preserve:
          'Keep a browser check that the interaction updates the displayed result across the boundary.',
        requirement:
          'Trace both expectations to the calculation and confirm its inputs. Prove matching cases at the owning unit before removing any browser assertions.',
      }
    }
    previous.set(operation, row)
  }
}

function queryValueMatchesLabel(url, label) {
  const query = url.includes('?') ? url.split('?')[1] : url
  if (!query.includes('=')) return false
  const cleanLabel = label.replace(/^[@#]/, '')
  return [...new URLSearchParams(query).values()].some(
    (value) => value === label || (cleanLabel.length > 0 && value === cleanLabel),
  )
}

function serverSetup(fn, imports) {
  // Check executing setup statements in this test, its enclosing suites, or the file itself.
  for (let scope = fn.body; scope; scope = scope.parent) {
    if (!(ts.isBlock(scope) || ts.isSourceFile(scope)) || scope.statements.length > 200) continue
    for (const statement of scope.statements) {
      let calls
      if (ts.isVariableStatement(statement))
        calls = statement.declarationList.declarations.map((d) => d.initializer)
      else calls = [expression(statement)]
      for (const node of calls) {
        if (
          !node ||
          !ts.isCallExpression(node) ||
          !ts.isIdentifier(node.expression) ||
          !node.arguments.length
        )
          continue
        const binding = imports.get(node.expression.text)
        if (binding?.name === 'setupServer' && binding.module === 'msw/node') return node
        if (
          binding?.module.startsWith('.') &&
          (binding.name === 'setupServer' ||
            (binding.name === 'default' && node.expression.text === 'setupServer'))
        )
          return node
        if (binding?.module === 'nock' && binding.name === 'default') return node
      }
    }
  }
}

function renderedLinkReview(fn, statements, imports, expectations, source) {
  const fromLibrary = (node, name) => {
    const binding = imports.get(nameOf(node))
    return (
      binding?.name === name &&
      /^@testing-library\/(?:react|vue|svelte|angular|preact|dom)$/.test(binding.module)
    )
  }
  let render
  const outerBindings = new Map()
  // Label the render boundary; the composed subject still needs source inspection to confirm its scope.
  for (const statement of statements) {
    const node = expression(statement)
    if (node && ts.isCallExpression(node) && fromLibrary(node.expression, 'render')) {
      render = node
      continue
    }
    if (!render) continue
    const inWait =
      node &&
      ts.isCallExpression(node) &&
      fromLibrary(node.expression, 'waitFor') &&
      callback(node.arguments[0])
    if (inWait && !awaitedStatement(statement)) continue
    const inner = inWait ? bodyStatements(inWait) : [statement]
    const bindings = inWait ? new Map() : outerBindings
    for (const stmt of inner) {
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const decl of stmt.declarationList.declarations)
          if (ts.isIdentifier(decl.name)) bindings.set(decl.name.text, decl.initializer)
        continue
      }
      const call = method(expression(stmt)),
        actual = matcher(call, expectations)
      if (!actual || call.name !== 'toHaveAttribute' || literal(call.args[0]) !== 'href') continue
      const queried = method(nameOf(actual) ? bindings.get(nameOf(actual)) : actual)
      if (
        !queried ||
        !fromLibrary(queried.owner, 'screen') ||
        !['getByRole', 'findByRole'].includes(queried.name) ||
        literal(queried.args[0]) !== 'link'
      )
        continue
      const label = literal(prop(queried.args[1], 'name')),
        contains = method(call.args[1])
      const expected =
        literal(call.args[1]) ??
        (contains?.name === 'stringContaining' && expectations.has(nameOf(contains.owner))
          ? literal(contains.args[0])
          : undefined)
      if (!label || !expected || !queryValueMatchesLabel(expected, label)) continue
      const setup = serverSetup(fn, imports)
      if (!setup) continue
      return {
        fromLayer: 'integration',
        toLayer: 'unit',
        reviewOnly: true,
        evidence: {
          pattern: 'rendered-link-url',
          setupLine: line(source, setup),
          renderLine: line(source, render),
          assertionLine: line(source, call.node),
          label,
          expected,
        },
        preserve: 'Keep the rendered accessible link and its connection to the correct destination.',
        requirement:
          'Confirm that the test integrates multiple parts. Find the URL builder and prove the same input and output in a focused test.',
      }
    }
  }
}

export function layerReviews(fn, imports, expectations, testNames, source) {
  const statements = bodyStatements(fn)
  if (statements.length > 100 || !statements.length) return []
  if (
    statements.some(
      (stmt) =>
        !(
          ts.isExpressionStatement(stmt) ||
          ts.isVariableStatement(stmt) ||
          ts.isReturnStatement(stmt) ||
          ts.isCallExpression(stmt) ||
          ts.isAwaitExpression(stmt)
        ),
    )
  )
    return []
  if (statements.slice(0, -1).some(ts.isReturnStatement)) return []
  if (
    statements.some((stmt) => {
      const call = method(expression(stmt))
      return call && testNames.has(nameOf(call.owner)) && ['skip', 'fixme'].includes(call.name)
    })
  )
    return []
  const row =
    mockResponseReview(fn, statements, expectations, source) ??
    repeatedNumericReview(fn, statements, source) ??
    renderedLinkReview(fn, statements, imports, expectations, source)
  return row ? [row] : []
}
