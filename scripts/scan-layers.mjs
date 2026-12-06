import ts from 'typescript'

// A match joins inputs and outcomes from executable statements. Titles and paths are display data.
const layers = ['unit', 'integration', 'e2e']
const domQueries = new Set([
  'getByText',
  'findByText',
  'getByRole',
  'findByRole',
  'getByLabelText',
  'getByTestId',
  'locator',
  'getByLabel',
])
const valueMatchers = new Set(['toBe', 'toEqual', 'toStrictEqual'])
const domTextMatchers = new Set(['toHaveText', 'toHaveTextContent', 'toHaveValue'])
const member = (node) =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    ? node.expression.name.text
    : undefined

function unwrap(node) {
  while (
    node &&
    (ts.isAwaitExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node))
  )
    node = node.expression
  return node
}

function base(node) {
  node = unwrap(node)
  while (node && (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node))) node = unwrap(node.expression)
  return node && ts.isIdentifier(node) ? node.text : undefined
}

// Read simple const bindings only. A call to an unknown helper never supplies a value.
function constant(node, bindings, depth = 0) {
  node = unwrap(node)
  if (!node || depth > 8) return
  if (ts.isIdentifier(node)) return constant(bindings.get(node.text), bindings, depth + 1)
  if (ts.isStringLiteralLike(node) && node.text.length <= 2048) return node.text
  if (ts.isNumericLiteral(node) && Number.isFinite(Number(node.text))) return Number(node.text)
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  )
    return -Number(node.operand.text)
  if (
    member(node) === 'repeat' &&
    ts.isStringLiteralLike(node.expression.expression) &&
    node.arguments.length === 1 &&
    ts.isNumericLiteral(node.arguments[0])
  ) {
    const count = Number(node.arguments[0].text),
      text = node.expression.expression.text
    if (Number.isSafeInteger(count) && count >= 0 && count <= 2048 && count * text.length <= 2048)
      return text.repeat(count)
  }
}

function literals(args, bindings) {
  const values = []
  for (const arg of args) {
    if (ts.isObjectLiteralExpression(arg)) {
      for (const prop of arg.properties) {
        if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)))
          return []
        const value = constant(prop.initializer, bindings)
        if (value === undefined) return []
        values.push({ field: prop.name.text, value })
      }
    } else {
      const value = constant(arg, bindings)
      if (value === undefined) return []
      values.push({ value })
    }
  }
  return values
}

function hasUnsupportedFlow(node, testNames) {
  if (ts.isFunctionLike(node)) return false
  if (node.flags & ts.NodeFlags.OptionalChain) return true
  if (
    ts.isIfStatement(node) ||
    ts.isConditionalExpression(node) ||
    ts.isSwitchStatement(node) ||
    ts.isIterationStatement(node, false) ||
    ts.isTryStatement(node) ||
    ts.isThrowStatement(node)
  )
    return true
  if (
    ts.isBinaryExpression(node) &&
    [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
    ].includes(node.operatorToken.kind)
  )
    return true
  if (['skip', 'fixme'].includes(member(node)) && testNames.has(base(node))) return true
  if (
    ['mockReturnValue', 'mockResolvedValue', 'mockImplementation', 'route', 'routeFromHAR'].includes(member(node))
  )
    return true
  return ts.forEachChild(node, (child) => hasUnsupportedFlow(child, testNames) || undefined) === true
}

export function layerImports(source) {
  const names = new Map()
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      !statement.importClause?.isTypeOnly
    ) {
      const module = statement.moduleSpecifier.text,
        clause = statement.importClause
      if (clause?.name) names.set(clause.name.text, { module, name: 'default' })
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
        for (const binding of clause.namedBindings.elements)
          if (!binding.isTypeOnly)
            names.set(binding.name.text, { module, name: (binding.propertyName ?? binding.name).text })
    }
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      const call = declaration.initializer
      if (
        !call ||
        !ts.isCallExpression(call) ||
        !ts.isIdentifier(call.expression) ||
        call.expression.text !== 'require' ||
        !call.arguments[0] ||
        !ts.isStringLiteralLike(call.arguments[0])
      )
        continue
      const module = call.arguments[0].text
      if (ts.isIdentifier(declaration.name)) names.set(declaration.name.text, { module, name: 'default' })
      if (ts.isObjectBindingPattern(declaration.name))
        for (const el of declaration.name.elements)
          if (ts.isIdentifier(el.name))
            names.set(el.name.text, { module, name: (el.propertyName ?? el.name).text })
    }
  }
  // A mocked module cannot establish that its implementation catches the same defect.
  const mocked = new Set()
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement)) continue
    const call = statement.expression
    if (
      ['mock', 'doMock', 'unstable_mockModule'].includes(member(call)) &&
      ['jest', 'vi'].includes(base(call)) &&
      call.arguments[0] &&
      ts.isStringLiteralLike(call.arguments[0])
    )
      mocked.add(call.arguments[0].text)
  }
  for (const [name, binding] of names) if (mocked.has(binding.module)) names.delete(name)
  return names
}

function fixtureNames(fn) {
  const names = new Map(),
    parameter = fn.parameters[0]?.name
  if (parameter && ts.isObjectBindingPattern(parameter))
    for (const el of parameter.elements) {
      if (ts.isIdentifier(el.name)) names.set(el.name.text, (el.propertyName ?? el.name).text)
    }
  return names
}

function completes(call, body) {
  while (ts.isParenthesizedExpression(call.parent)) call = call.parent
  return call === body || ts.isAwaitExpression(call.parent) || ts.isReturnStatement(call.parent)
}

function lineOf(node, source) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

export function layerFacts(fn, imports, expectations, testNames, source) {
  if (hasUnsupportedFlow(fn.body, testNames)) return []
  const fixtures = fixtureNames(fn),
    bindings = new Map(),
    result = []
  const library = (name) => imports.get(name)?.module.startsWith('@testing-library/')
  const from = (name, fnName) => library(name) && imports.get(name)?.name === fnName
  const page = (name) => fixtures.get(name) === 'page'
  const request = (name) => fixtures.get(name) === 'request' || imports.get(name)?.module === 'supertest'
  const statements = ts.isBlock(fn.body) ? fn.body.statements : [fn.body]
  let layer,
    inputs = []
  function resolve(node, depth = 0) {
    node = unwrap(node)
    if (depth < 8 && node && ts.isIdentifier(node) && bindings.has(node.text))
      return resolve(bindings.get(node.text), depth + 1)
    return node
  }
  function origin(node) {
    const name = base(node),
      binding = bindings.get(name)
    return binding ? base(resolve(binding)) : name
  }
  function requestInputs(call) {
    if (!call || !ts.isCallExpression(call) || !request(origin(call))) return []
    if (member(call) === 'send') return literals(call.arguments, bindings)
    if (['post', 'put', 'patch', 'get'].includes(member(call))) {
      const options = call.arguments[1]
      if (options && ts.isObjectLiteralExpression(options)) {
        const payload = options.properties.find(
          (p) => ts.isPropertyAssignment(p) && ['data', 'params', 'form'].includes(p.name.getText(source))
        )
        if (payload) return literals([payload.initializer], bindings)
      }
    }
    return []
  }
  function responsePayload(subject) {
    let node = subject
    for (let depth = 0; depth < 8 && node && ts.isPropertyAccessExpression(node); depth++) {
      if (node.name.text === 'body') return requestInputs(resolve(node.expression))
      node = resolve(node.expression)
    }
    if (node && member(node) === 'json') return requestInputs(resolve(node.expression.expression))
    return []
  }
  function fieldName(locator) {
    locator = resolve(locator)
    if (!locator || !ts.isCallExpression(locator)) return
    if (['getByLabel', 'getByLabelText'].includes(member(locator))) return constant(locator.arguments[0], bindings)
    if (
      member(locator) === 'getByRole' &&
      locator.arguments[1] &&
      ts.isObjectLiteralExpression(locator.arguments[1])
    ) {
      const label = locator.arguments[1].properties.find(
        (p) => ts.isPropertyAssignment(p) && p.name.getText(source) === 'name'
      )
      if (label) return constant(label.initializer, bindings)
    }
  }
  function formInput(value, locator, textEntry) {
    const field = fieldName(locator),
      scalar = constant(value, bindings)
    if (scalar === undefined) inputs = undefined
    else inputs?.push({ value: scalar, field: typeof field === 'string' ? field : undefined, textEntry })
  }
  function observe(call) {
    if (!ts.isCallExpression(call)) return
    const name = base(call),
      root = origin(call),
      method = member(call)
    if (page(root)) layer = 'e2e'
    else if (!layer && (request(root) || library(root))) layer = 'integration'
    if (page(root) && ['goto', 'reload', 'goBack', 'goForward', 'waitForNavigation'].includes(method)) inputs = []
    if (page(root) && ['fill', 'pressSequentially', 'selectOption'].includes(method)) {
      const receiver = resolve(call.expression.expression)
      const value = ts.isIdentifier(receiver) && page(receiver.text) ? call.arguments[1] : call.arguments[0]
      if (completes(call, fn.body)) formInput(value, receiver, method !== 'selectOption')
      else inputs = undefined
    }
    if (library(root) && ['type', 'selectOptions'].includes(method))
      formInput(call.arguments[1], call.arguments[0], method === 'type')
    if (from(name, 'render')) {
      const jsx = call.arguments[0],
        props =
          jsx &&
          (ts.isJsxSelfClosingElement(jsx)
            ? jsx.attributes
            : ts.isJsxElement(jsx)
              ? jsx.openingElement.attributes
              : null)
      for (const prop of props?.properties ?? [])
        if (
          ts.isJsxAttribute(prop) &&
          prop.initializer &&
          !['className', 'id', 'key', 'data-testid'].includes(prop.name.getText(source))
        ) {
          const initializer = ts.isJsxExpression(prop.initializer) ? prop.initializer.expression : prop.initializer
          const value = constant(initializer, bindings)
          if (value === undefined) inputs = undefined
          else inputs?.push({ value, field: prop.name.getText(source) })
        }
    }
  }
  function traverse(node) {
    if (ts.isFunctionLike(node)) return
    ts.forEachChild(node, traverse)
    observe(node)
  }
  for (const statement of statements) {
    if (ts.isReturnStatement(statement) && !statement.expression) break
    let expr =
      ts.isExpressionStatement(statement) || ts.isReturnStatement(statement) ? statement.expression : statement
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        if (!d.initializer) continue
        traverse(d.initializer)
        if (statement.declarationList.flags & ts.NodeFlags.Const && ts.isIdentifier(d.name))
          bindings.set(d.name.text, d.initializer)
      }
      continue
    }
    expr = unwrap(expr)
    traverse(expr)
    const method = member(expr),
      expect = method && expr.expression.expression
    if (
      !expect ||
      !ts.isCallExpression(expect) ||
      !ts.isIdentifier(expect.expression) ||
      !expectations.has(expect.expression.text)
    ) {
      if (ts.isReturnStatement(statement)) break
      continue
    }
    const actual = resolve(expect.arguments[0]),
      root = actual && origin(actual)
    const line = lineOf(expr, source)
    let outcome,
      unitModule,
      testLayer = layer,
      observedInputs = inputs
    if (
      actual &&
      ts.isCallExpression(actual) &&
      ts.isIdentifier(actual.expression) &&
      imports.get(actual.expression.text)?.module.startsWith('.') &&
      valueMatchers.has(method) &&
      !layer
    ) {
      observedInputs = literals(actual.arguments, bindings)
      outcome = constant(expr.arguments[0], bindings)
      unitModule = imports.get(actual.expression.text).module
      testLayer = 'unit'
    } else if (actual && valueMatchers.has(method) && responsePayload(actual).length) {
      testLayer = 'integration'
      observedInputs = responsePayload(actual)
      outcome = constant(expr.arguments[0], bindings)
    } else if (
      actual &&
      (page(root) || library(root)) &&
      domQueries.has(member(actual)) &&
      domTextMatchers.has(method)
    ) {
      outcome = constant(expr.arguments[0], bindings)
    } else if (
      actual &&
      ts.isCallExpression(actual) &&
      (page(root) || library(root)) &&
      ['getByText', 'findByText'].includes(member(actual)) &&
      ['toBeVisible', 'toBeInTheDocument'].includes(method)
    ) {
      outcome = constant(actual.arguments[0], bindings)
    }
    if (
      testLayer &&
      (testLayer !== 'e2e' || completes(expr, fn.body)) &&
      outcome !== undefined &&
      observedInputs?.length &&
      observedInputs.length <= 8 &&
      !observedInputs.some((i) => i.value === outcome)
    )
      result.push({ layer: testLayer, inputs: observedInputs, outcome, line, unitModule })
    inputs = []
    if (ts.isReturnStatement(statement)) break
  }
  return result
}

function normalizedValue(input) {
  if (typeof input.value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(input.value)) {
    const value = Number(input.value)
    if (Number.isSafeInteger(value) && String(value) === input.value) return value
  }
  return input.value
}

const normalizedField = (field) => (typeof field === 'string' ? field.toLowerCase().replace(/[^a-z0-9]/g, '') : '')
const identifierField = (name) =>
  /(?:^|[^a-z])(?:id|code|sku|zip|pin)(?:$|[^a-z])|reference|identifier|account|postal|serial|password/i.test(
    (name ?? '').replace(/([a-z])([A-Z])/g, '$1 $2')
  )

function comparable(a, b) {
  const aNames = a.inputs.map((input) => normalizedField(input.field))
  const bNames = b.inputs.map((input) => normalizedField(input.field))
  if (aNames.some(Boolean) && bNames.some(Boolean) && !aNames.some((name, i) => name && name === bNames[i]))
    return false
  let converted = false,
    corroborated = false
  for (const [i, left] of a.inputs.entries()) {
    const right = b.inputs[i]
    if (aNames[i] && bNames.includes(aNames[i]) && aNames[i] !== bNames[i]) return false
    if (bNames[i] && aNames.includes(bNames[i]) && bNames[i] !== aNames[i]) return false
    if (left.value === right.value) {
      if (typeof left.value === 'string' && left.value.trim() && aNames[i] && aNames[i] === bNames[i])
        corroborated = true
    } else {
      const text = typeof left.value === 'string' ? left : right
      if (!text.textEntry || identifierField(left.field) || identifierField(right.field)) return false
      converted = true
    }
  }
  // Numeric text alone cannot identify a rule. Require a second matching, named field and a specific outcome.
  return !converted || (corroborated && typeof a.outcome === 'string' && a.outcome.trim().length >= 8)
}

export function layerCandidates(cases, bounded) {
  const groups = new Map(),
    result = []
  for (const c of cases)
    for (const fact of c.facts) {
      // One small input and a generic success value appear in unrelated checks.
      if (fact.inputs.length === 1 && (typeof fact.outcome !== 'string' || fact.outcome.trim().length < 4))
        continue
      const key = JSON.stringify([fact.inputs.map(normalizedValue), fact.outcome])
      if (!groups.has(key)) groups.set(key, new Map())
      const group = groups.get(key)
      if (!group.has(fact.layer)) group.set(fact.layer, [])
      group.get(fact.layer).push({ ...c, fact })
    }
  for (const group of groups.values()) {
    // Widely repeated values are weak identifiers. Skip ambiguous groups before pairing them.
    if ([...group.values()].some((matches) => matches.length > 12)) continue
    for (let i = 1; i < layers.length; i++)
      for (const hi of group.get(layers[i]) ?? []) {
        for (const lowerLayer of layers.slice(0, i))
          for (const lo of group.get(lowerLayer) ?? []) {
            if (
              (hi.path === lo.path && hi.declaration.line === lo.declaration.line) ||
              !comparable(hi.fact, lo.fact)
            )
              continue
            if (bounded && result.length >= 500) throw new RangeError('Too many cross-layer matches in this scan.')
            result.push({
              kind: 'layer-overlap',
              path: hi.path,
              runner: hi.runner,
              cases: [hi.declaration],
              fromLayer: hi.fact.layer,
              toLayer: lo.fact.layer,
              lower: { path: lo.path, runner: lo.runner, ...lo.declaration },
              evidence: {
                inputs: hi.fact.inputs.map((i) => i.value),
                lowerInputs: lo.fact.inputs.map((i) => i.value),
                higherFields: hi.fact.inputs.map((i) => i.field ?? null),
                lowerFields: lo.fact.inputs.map((i) => i.field ?? null),
                outcome: hi.fact.outcome,
                higherLine: hi.fact.line,
                lowerLine: lo.fact.line,
              },
              reviewOnly: true,
              strength: 10,
            })
          }
      }
  }
  return result
}
