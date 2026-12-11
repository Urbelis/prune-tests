import ts from 'typescript'
import { attr, identifier, jsxTag, literal } from './trace-client-jsx.mjs'
import { body, callable, callOf, ref, within } from './scan-browser-source.mjs'

function renders(graph, id) {
  return (graph.selectors.get(id) ?? []).flatMap(location => {
    const source = graph.source(location.path)
    return within(source, jsxTag).filter(node => ref(node).line === location.line &&
      literal(attr(node, 'testId') ?? attr(node, 'data-testid')) === id)
  })
}

// Interpret only a fixed, anchored digit range. Do not execute a repository regex.
function digitRange(node, value) {
  if (!node || !ts.isRegularExpressionLiteral(node)) return
  const range = /^\/\^(\\\+)?\\d\{(\d{1,2}),(\d{1,2})\}\$\/$/.exec(node.text)
  if (!range) return
  const [, prefix, min, max] = range
  const text = value.trim()
  const digits = prefix && text.startsWith('+') ? text.slice(1) : text
  return (!prefix || text.startsWith('+')) && /^[0-9]+$/.test(digits) && digits.length >= Number(min) && digits.length <= Number(max)
}

const enclosing = node => callable(ts.findAncestor(node?.parent, n => Boolean(callable(n))))
const returns = node => within(node, ts.isReturnStatement, true).length > 0
const uses = (node, name) => Boolean(name && within(node, n => identifier(n) === name, true).length)

function guardValue(guard, graph, value) {
  const conditions = body(guard).filter(ts.isIfStatement)
  if (conditions.length !== 2 || !conditions.every(n => returns(n.thenStatement))) return
  const [empty, format] = conditions
  const negative = format.expression
  const test = ts.isPrefixUnaryExpression(negative) && negative.operator === ts.SyntaxKind.ExclamationToken && callOf(negative.operand)
  if (test?.name !== 'test') return
  const trimmed = callOf(graph.value(test.args[0]))
  const param = identifier(guard.parameters[0]?.name)
  if (!param || trimmed?.name !== 'trim' || identifier(trimmed.owner) !== param) return
  const blank = empty.expression
  if (!ts.isBinaryExpression(blank) || blank.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    literal(blank.right) !== 0 || !ts.isPropertyAccessExpression(blank.left) ||
    blank.left.name.text !== 'length' || identifier(blank.left.expression) !== identifier(test.args[0])) return
  const last = body(guard).at(-1)
  if (!last || !ts.isReturnStatement(last) || identifier(last.expression) !== 'undefined') return
  const regex = graph.value(test.owner)
  const allowed = digitRange(regex, value)
  if (allowed !== undefined) return { allowed, regex }
}

export function traceBrowserValidation(graph, fill, click, assertion) {
  const fieldId = fill.subject.label.replace(/--input$/, '')
  if (typeof fill.value !== 'string' || fill.subject.kind !== 'getByTestId' || click.subject.kind !== 'getByTestId' ||
    assertion.subject.kind !== 'locator' || !assertion.subject.label.includes(`[data-testid="${fieldId}"]`) ||
    !/\bvalidation\b/.test(assertion.subject.label)) return
  let buttons = renders(graph, click.subject.label)
  const fixture = click.fixture === fill.fixture && click.fixture?.replace(/(?:Page|Screen|View)$/, '')
    .replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
  const useScope = buttons.length > 1 && fixture
  if (useScope) buttons = buttons.filter(button => button.getSourceFile().fileName.split(/[^a-z0-9]+/).includes(fixture))
  if (buttons.length !== 1) return
  const submit = callable(graph.value(attr(buttons[0], 'onClick')))
  const view = enclosing(submit)
  if (!submit || !view) return
  const components = new Map(within(view.body, jsxTag).map(tag => [graph.value(tag.tagName), tag]))
  const fields = renders(graph, fieldId).map(input => ({ input, field: enclosing(input) }))
    .filter(({ input, field }) => field && components.has(field) && attr(input, 'validation'))
  if (fields.length !== 1) return
  const [{ input, field }] = fields
  const fieldCall = components.get(field)
  const blur = callable(graph.value(attr(input, 'onBlur')))
  if (!blur) return
  const params = field.parameters[0]?.name
  if (!params || !ts.isObjectBindingPattern(params)) return
  const names = params.elements.map(p => identifier(p.name)).filter(Boolean)
  const error = names.find(name => uses(attr(input, 'validation'), name))
  if (!error) return
  const storedError = fieldCall && identifier(attr(fieldCall, error))
  if (!storedError) return
  const errorGuard = body(submit).find(n => ts.isIfStatement(n) && identifier(n.expression) === storedError && returns(n.thenStatement))
  if (!errorGuard) return
  for (const statement of body(blur).filter(ts.isVariableStatement)) {
    for (const declaration of statement.declarationList.declarations) {
      const call = callOf(declaration.initializer), decision = identifier(declaration.name)
      const event = identifier(blur.parameters[0]?.name)
      const arg = call?.args[0]
      if (!call || call.owner || !decision || !event || !arg || !ts.isPropertyAccessExpression(arg) || arg.name.text !== 'value' ||
        !ts.isPropertyAccessExpression(arg.expression) || arg.expression.name.text !== 'target' || identifier(arg.expression.expression) !== event) continue
      const guard = callable(graph.value(call.node.expression))
      const result = guard && guardValue(guard, graph, fill.value)
      if (!result) continue
      const failed = body(blur).find(n => ts.isIfStatement(n) && identifier(n.expression) === decision)
      const effects = within(failed?.thenStatement, ts.isCallExpression, true).map(callOf).flatMap(c => {
        const helper = c && !c.owner && callable(graph.value(c.node.expression))
        return helper ? [c, ...within(helper.body, ts.isCallExpression, true).map(callOf)] : [c]
      })
      const setter = effects.find(c => c && !c.owner && names.includes(c.name) && attr(fieldCall, c.name))
      const setError = setter && identifier(attr(fieldCall, setter.name))
      if (!setError) continue
      const evidence = { input: ref(input), validator: ref(result.regex), submitGuard: ref(errorGuard), value: fill.value,
        ...(useScope ? { fixture: click.fixture } : {}) }
      if (!result.allowed) return { ...evidence, decision: 'client-rejects' }
      for (const statement of body(submit).filter(ts.isVariableStatement)) {
        if (statement.pos < errorGuard.pos) continue
        for (const declaration of statement.declarationList.declarations) {
          const awaitCall = declaration.initializer && ts.isAwaitExpression(declaration.initializer) && callOf(declaration.initializer.expression)
          const response = identifier(declaration.name)
          const responseGuard = response && body(submit).find(n => ts.isIfStatement(n) && n.pos > statement.pos &&
            within(n.expression, ts.isBinaryExpression, true).some(expr => expr.operatorToken.kind === ts.SyntaxKind.InKeyword &&
              literal(expr.left) === 'errors' && identifier(expr.right) === response) &&
            within(n.thenStatement, ts.isCallExpression, true).map(callOf).some(c => c && !c.owner && c.name === setError && c.args.some(a => uses(a, response))))
          const adapter = awaitCall && !awaitCall.owner && callable(graph.value(awaitCall.node.expression))
          const endpoint = adapter && within(adapter.body, ts.isCallExpression, true).map(callOf).find(c =>
            c?.owner && ['post', 'put', 'patch'].includes(c.name) && typeof literal(c.args[0]) === 'string')
          if (responseGuard && endpoint) return { ...evidence, decision: 'service-response',
            submit: ref(awaitCall.node), response: ref(responseGuard),
            request: { ...ref(endpoint.node), method: endpoint.name.toUpperCase(), route: literal(endpoint.args[0]) } }
        }
      }
    }
  }
}
