import ts from 'typescript'

const observers = new Set(['waitForRequest', 'waitForResponse'])
const navigations = new Set(['goto', 'reload', 'goBack', 'goForward'])

function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node))
  )
    node = node.expression
  return node
}

function memberCall(expression) {
  const call = unwrap(expression)
  if (
    !call ||
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(call.expression) ||
    call.flags & ts.NodeFlags.OptionalChain
  )
    return
  const access = call.expression
  return { call, name: access.name.text, receiver: access.expression }
}

function statementValue(statement) {
  if (!statement) return {}
  if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
    const declarations = statement.declarationList.declarations
    if (declarations.length === 1)
      return { binding: declarations[0].name, value: unwrap(declarations[0].initializer) }
  }
  if (ts.isExpressionStatement(statement) || ts.isReturnStatement(statement))
    return { value: unwrap(statement.expression) }
  return {}
}

function awaited(expression) {
  return expression && ts.isAwaitExpression(expression) ? unwrap(expression.expression) : undefined
}

function baseIdentifier(expression) {
  let node = unwrap(expression)
  while (
    node &&
    (ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isCallExpression(node) ||
      ts.isAwaitExpression(node))
  )
    node = unwrap(node.expression)
  return node && ts.isIdentifier(node) ? node.text : undefined
}

function sameReceiver(left, right) {
  function parts(receiver) {
    const names = []
    let node = unwrap(receiver)
    while (ts.isPropertyAccessExpression(node)) {
      names.unshift(node.name.text)
      node = unwrap(node.expression)
    }
    if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword)
      return [node.getText(), ...names].join('.')
  }
  const receiver = parts(left)
  return receiver !== undefined && receiver === parts(right)
}

// Match straight-line statements or a literal Promise.all array in evaluation order.
function sequence(statements, index) {
  const first = statementValue(statements[index])
  const all = memberCall(awaited(first.value))
  if (all?.name === 'all' && ts.isIdentifier(all.receiver) && all.receiver.text === 'Promise') {
    const array = all.call.arguments[0]
    if (!array || !ts.isArrayLiteralExpression(array) || array.elements.length !== 2) return
    const [watch, trigger] = array.elements.map(memberCall)
    if (
      !observers.has(watch?.name) ||
      !navigations.has(trigger?.name) ||
      !sameReceiver(watch.receiver, trigger.receiver)
    )
      return
    const result =
      first.binding && ts.isArrayBindingPattern(first.binding) ? first.binding.elements[0]?.name : undefined
    return { watch, trigger, completion: all.call, result, next: index + 1, form: 'Promise.all' }
  }
  const watch = memberCall(first.value)
  if (!observers.has(watch?.name) || !first.binding || !ts.isIdentifier(first.binding)) return
  const action = statements[index + 1]
  if (!action || ts.isReturnStatement(action)) return
  const trigger = memberCall(awaited(statementValue(action).value))
  if (!navigations.has(trigger?.name) || !sameReceiver(watch.receiver, trigger.receiver)) return
  const last = statementValue(statements[index + 2])
  const pending = awaited(last.value)
  if (!pending || !ts.isIdentifier(pending) || pending.text !== first.binding.text) return
  return {
    watch,
    trigger,
    completion: last.value,
    result: last.binding,
    next: index + 3,
    form: 'ordered-await',
  }
}

function sourceRef(node, source) {
  return {
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    end: source.getLineAndCharacterOfPosition(node.end).line + 1,
  }
}

function excerpt(node, source) {
  if (!node) return null
  const raw = node.getText(source)
  return raw.length > 420 ? raw.slice(0, 419) + '…' : raw
}

function resultAssertions(statements, match, expectations, source) {
  if (!match.result || !ts.isIdentifier(match.result)) return []
  const result = match.result.text
  const bodies = new Set(),
    found = []
  for (const statement of statements.slice(match.next)) {
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break
    const { value, binding } = statementValue(statement)
    const expression = awaited(value) ?? value
    const method = memberCall(expression)
    if (!method) continue
    if (
      binding &&
      ts.isIdentifier(binding) &&
      ['json', 'text', 'body', 'postDataJSON'].includes(method.name) &&
      ts.isIdentifier(method.receiver) &&
      method.receiver.text === result
    ) {
      bodies.add(binding.text)
      continue
    }
    // Use the subject to trace the value. Preserve negation and the matcher arguments.
    let target = method.receiver
    const matcher = [method.name]
    while (ts.isPropertyAccessExpression(target)) {
      matcher.unshift(target.name.text)
      target = target.expression
    }
    if (
      !ts.isCallExpression(target) ||
      !ts.isIdentifier(target.expression) ||
      !expectations.has(target.expression.text) ||
      !target.arguments.length
    )
      continue
    const subject = target.arguments[0]
    const base = baseIdentifier(subject)
    if (base !== result && !bodies.has(base)) continue
    const read = memberCall(awaited(unwrap(subject)) ?? subject)
    let from = bodies.has(base) ? 'body' : 'observed-result'
    if (read && ts.isIdentifier(read.receiver) && read.receiver.text === result) {
      if (['status', 'statusText'].includes(read.name)) from = 'status'
      if (['json', 'text', 'body', 'postDataJSON'].includes(read.name)) from = 'body'
    }
    found.push({
      ...sourceRef(method.call, source),
      from,
      subject: excerpt(subject, source),
      matcher: matcher.join('.'),
      matcherArguments: method.call.arguments.map((arg) => excerpt(arg, source)),
    })
  }
  return found
}

function routeStub(call, source) {
  const handler = call.arguments[1]
  if (!handler || !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) return []
  const param = handler.parameters[0]?.name
  if (!param || !ts.isIdentifier(param)) return []
  const found = []
  function inspect(value) {
    const m = memberCall(value)
    if (m?.name !== 'fulfill' || !ts.isIdentifier(m.receiver) || m.receiver.text !== param.text) return
    const arg = m.call.arguments[0]
    const options =
      arg && ts.isObjectLiteralExpression(arg)
        ? arg.properties.filter((p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
        : []
    const properties = options.map((p) => p.name.getText(source))
    const supplied = Object.fromEntries(
      options.flatMap((p) => {
        const key = ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) ? p.name.text : undefined
        return ['body', 'status', 'json'].includes(key)
          ? [[key, excerpt(p.initializer ?? p.name, source)]]
          : []
      })
    )
    found.push({
      routeLine: sourceRef(call, source).line,
      ...sourceRef(m.call, source),
      pattern: excerpt(call.arguments[0], source),
      properties,
      supplied,
    })
  }
  if (ts.isBlock(handler.body)) {
    for (const statement of handler.body.statements) {
      const { value } = statementValue(statement)
      inspect(awaited(value) ?? (ts.isReturnStatement(statement) ? value : undefined))
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break
    }
  } else inspect(awaited(handler.body) ?? handler.body)
  return found
}

function conditional(node) {
  return (
    ts.isIfStatement(node) ||
    ts.isSwitchStatement(node) ||
    ts.isConditionalExpression(node) ||
    ts.isIterationStatement(node, false) ||
    ts.isTryStatement(node) ||
    (ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(node.operatorToken.kind))
  )
}

export function navigationFacts(body, expectations, tests, source) {
  const observed = [],
    invocations = [],
    stubs = []
  function maySkip(node) {
    const m = memberCall(node)
    if (m && ['skip', 'fixme'].includes(m.name) && ts.isIdentifier(m.receiver) && tests.has(m.receiver.text))
      return true
    return ts.forEachChild(node, maySkip)
  }
  if (maySkip(body)) return { observed, invocations, stubs }
  function visit(node) {
    // An ordinary nested callback can run later or never. Playwright's awaited step runs its callback.
    if (ts.isFunctionLike(node) || conditional(node)) return
    if (ts.isBlock(node)) {
      for (let i = 0; i < node.statements.length; i++) {
        const statement = node.statements[i]
        const match = sequence(node.statements, i)
        if (match) {
          const { watch, trigger, completion, form } = match
          observed.push({
            form,
            receiver: excerpt(watch.receiver, source),
            observer: {
              ...sourceRef(watch.call, source),
              api: watch.name,
              condition: excerpt(watch.call.arguments[0], source),
            },
            trigger: { ...sourceRef(trigger.call, source), api: trigger.name },
            completion: sourceRef(completion, source),
            resultAssertions: resultAssertions(node.statements, match, expectations, source),
          })
        }
        visit(statement)
        if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break
      }
      return
    }
    if (ts.isAwaitExpression(node) || ts.isReturnStatement(node)) {
      const value = unwrap(node.expression)
      if (value && ts.isCallExpression(value) && !(value.flags & ts.NodeFlags.OptionalChain)) {
        const m = memberCall(value)
        if (m?.name === 'step' && ts.isIdentifier(m.receiver) && tests.has(m.receiver.text)) {
          const callback = value.arguments[1]
          if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)))
            visit(callback.body)
        }
        if (m?.name === 'route' && ts.isAwaitExpression(node)) stubs.push(...routeStub(value, source))
        if (m || ts.isIdentifier(value.expression))
          invocations.push({
            member: Boolean(m),
            name: m ? m.name : value.expression.text,
            ...sourceRef(value, source),
          })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(body)
  return { observed, invocations, stubs }
}

export function navigationHelpers(source, expectations, tests) {
  if (!/\bwaitFor(?:Request|Response)\b/.test(source.text)) return []
  const helpers = []
  function visit(node) {
    let member = false,
      fn
    if (
      ts.isMethodDeclaration(node) &&
      ts.isClassDeclaration(node.parent) &&
      ts.isSourceFile(node.parent.parent)
    ) {
      member = true
      fn = node
    } else if (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)) fn = node
    else if (
      ts.isVariableDeclaration(node) &&
      ts.isVariableStatement(node.parent.parent) &&
      ts.isSourceFile(node.parent.parent.parent) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      fn = node.initializer
    if (fn?.body && node.name && ts.isIdentifier(node.name)) {
      const { observed } = navigationFacts(fn.body, expectations, tests, source)
      if (observed.length) helpers.push({ name: node.name.text, member, observed })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return helpers
}
