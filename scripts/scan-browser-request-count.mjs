import ts from 'typescript'
import { identifier, literal } from './trace-client-jsx.mjs'
import { body, callable, callOf, executed, property, ref, within } from './scan-browser-source.mjs'

function expression(fn) {
  if (!fn?.body) return
  if (!ts.isBlock(fn.body)) return fn.body
  const last = fn.body.statements.at(-1)
  if (last && ts.isReturnStatement(last)) return last.expression
}

export function routeCounter(call, handler) {
  const owner = callable(ts.findAncestor(call.node.parent, node => Boolean(callable(node))))
  const object = expression(owner)
  if (!object || !ts.isObjectLiteralExpression(object)) return
  const increments = within(handler.body, node => ts.isBinaryExpression(node) || ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node), true)
    .flatMap(node => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && literal(node.right) === 1)
        return [identifier(node.left)]
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) && node.operator === ts.SyntaxKind.PlusPlusToken)
        return [identifier(node.operand)]
      return []
    })
  return object.properties.flatMap(entry => {
    if (!ts.isPropertyAssignment(entry) || !identifier(entry.name)) return []
    const member = callable(entry.initializer), count = identifier(expression(member))
    const declared = body(owner).some(stmt => ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(decl =>
      identifier(decl.name) === count && literal(decl.initializer) === 0))
    const shadowed = count && (handler.parameters.some(param => identifier(param.name) === count) ||
      within(handler.body, ts.isVariableDeclaration, true).some(decl => identifier(decl.name) === count))
    return count && increments.includes(count) && declared && !shadowed ? [{ accessor: identifier(entry.name), ...ref(entry) }] : []
  })
}

export function nonCompletingRoute(graph, handler) {
  return body(handler).find(stmt => {
    if (!ts.isExpressionStatement(stmt) || !ts.isAwaitExpression(stmt.expression)) return false
    const pending = stmt.expression.expression
    if (!ts.isNewExpression(pending) || identifier(pending.expression) !== 'Promise' || graph.value(pending.expression) || pending.arguments?.length !== 1) return false
    const executor = callable(graph.value(pending.arguments[0]))
    if (!executor || executor.parameters.length) return false
    return body(executor).length === 0 || identifier(expression(executor)) === 'undefined'
  })
}

const comparisons = new Set(['toBe', 'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual'])

export function reviewMockedRequestCount(facts, graph) {
  const routes = facts.routes.filter(route => route.counters?.length && route.responses.some(response =>
    response.operation === 'pending' || response.operation === 'abort' || response.status >= 400 && response.status < 600))
  if (!routes.length) return
  let budget = 100
  function sampledCounter(node, bindings) {
    const init = graph.value(node)
    if (!init || !ts.isAwaitExpression(init)) return
    const invocation = callOf(init.expression)
    if (!invocation || invocation.owner) return
    const fn = callable(graph.value(invocation.node.expression)), returned = identifier(expression(fn))
    if (!returned) return
    for (const [index, param] of fn.parameters.entries()) {
      const count = bindings.get(identifier(invocation.args[index]))
      const sourceName = identifier(param.name)
      if (!count || !sourceName) continue
      const readsCounter = node => {
        const call = callOf(graph.value(node))
        return call && !call.owner && call.name === sourceName && !call.args.length
      }
      const declared = body(fn).some(stmt => ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(decl =>
        identifier(decl.name) === returned && readsCounter(decl.initializer)))
      if (!declared) continue
      const updates = within(fn.body, ts.isBinaryExpression).filter(node => identifier(node.left) === returned &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
      if (updates.every(update => update.operatorToken.kind === ts.SyntaxKind.EqualsToken && readsCounter(update.right)))
        return { ...count, sample: ref(invocation.node) }
    }
  }
  function counter(node, bindings) {
    const call = callOf(node)
    if (!call) return sampledCounter(node, bindings)
    if (!call.owner && !call.args.length) return bindings.get(call.name)
    const init = graph.value(call.owner)
    if (!init || !ts.isAwaitExpression(init)) return
    const setup = ref(init.expression)
    for (const route of routes) {
      if (route.setup.path !== setup.path || route.setup.line !== setup.line) continue
      const accessor = route.counters.find(entry => entry.accessor === call.name)
      if (accessor) return { route, accessor }
    }
  }
  function readCondition(test, bindings) {
    const call = callOf(test)
    if (!call || !comparisons.has(call.name)) return
    const observed = callOf(call.owner)
    const isExpect = name => graph.isExpect(call.node, name)
    const direct = observed && !observed.owner && isExpect(observed.name)
    const poll = observed?.name === 'poll' && isExpect(identifier(observed.owner))
    if (!direct && !poll) return
    const expected = literal(graph.value(call.args[0]))
    const count = counter(poll ? expression(callable(observed.args[0])) : observed.args[0], bindings)
    if (count && typeof expected === 'number' && expected >= 0)
      return { assertion: ref(call.node), matcher: call.name, expected, counter: count.accessor,
        ...(count.sample ? { sample: count.sample } : {}),
        route: { path: count.route.path, line: count.route.line, route: count.route.route, setup: count.route.setup },
        responses: count.route.responses.map(({ strings, ...response }) => response) }
  }
  const preferred = (previous, next) => {
    if (!previous) return next
    if (!next) return previous
    if (next.matcher.startsWith('toBeLessThan') && !previous.matcher.startsWith('toBeLessThan')) return next
    return previous
  }
  function inspect(fn, bindings = new Map(), depth = 0) {
    if (depth > 4 || --budget <= 0) return
    let result
    executed(fn, () => false, call => {
      const observation = readCondition(call.node, bindings)
      if (observation) result = preferred(result, observation)
      if (observation || call.owner) return
      const helper = callable(graph.value(call.node.expression))
      if (!helper) return
      const next = new Map()
      for (const [index, param] of helper.parameters.entries()) {
        const arg = call.args[index]
        if (identifier(param.name)) {
          const captured = bindings.get(identifier(arg)) ?? counter(expression(callable(arg)), bindings)
          if (captured) next.set(identifier(param.name), captured)
        } else if (ts.isObjectBindingPattern(param.name)) {
          const object = graph.value(arg)
          for (const part of param.name.elements) {
            const value = property(object, identifier(part.propertyName ?? part.name))
            const captured = bindings.get(identifier(value)) ?? counter(expression(callable(value)), bindings)
            if (captured) next.set(identifier(part.name), captured)
          }
        }
      }
      if (next.size) result = preferred(result, inspect(helper, next, depth + 1))
    }, () => undefined, expression => Boolean(readCondition(expression, bindings)))
    return result
  }
  return inspect(facts.fn)
}
