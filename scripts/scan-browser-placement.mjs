import ts from 'typescript'
import { attr, identifier, literal } from './trace-client-jsx.mjs'
import { body, browserSource, callable, callOf, executed, property, ref, within } from './scan-browser-source.mjs'
import { traceBrowserValidation } from './scan-browser-validation.mjs'
import { dialogDismissal, traceLocalRender } from './scan-browser-ui-state.mjs'
import { nonCompletingRoute, reviewMockedRequestCount, routeCounter } from './scan-browser-request-count.mjs'
import { caseInputs, repeatedVariantRender } from './scan-browser-variants.mjs'

const targets = new Set(['getByTestId', 'getByText', 'getByRole', 'getByLabel', 'locator'])
const checks = new Set(['toBeVisible', 'toBeHidden', 'toHaveText', 'toContainText', 'toHaveAttribute', 'toBeInTheDocument'])
const native = new Set(['goBack', 'goForward', 'frameLocator', 'waitForEvent', 'grantPermissions', 'evaluate', 'evaluateAll', 'readText', 'writeText'])
const movement = new Set(['goto', 'reload', 'waitForURL', 'toHaveURL'])
const act = new Set(['click', 'hover', 'fill', 'press', 'check', 'uncheck', 'selectOption', 'setInputFiles'])
const variantBoundaries = new Set([...act, ...native, 'waitForURL', 'toHaveURL'])
const renderedId = /^[-\w]+$/
const words = text => String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !/^(?:api|https|external|page|public|data|test|content|html|code|request|user|error|help|center|modal|button|dialog|header|search)$/.test(w))
const related = (a, b) => words(a).some(word => words(b).includes(word))

function pathOf(node) {
  if (!node) return []
  if (ts.isPropertyAccessExpression(node) && !(node.flags & ts.NodeFlags.OptionalChain))
    return [...pathOf(node.expression), node.name.text]
  return identifier(node) ? [identifier(node)] : node.kind === ts.SyntaxKind.ThisKeyword ? ['this'] : []
}

function namedMember(cls, name) {
  return cls?.members.find(m => identifier(m.name) === name)
}

function matchCall(call, isExpect) {
  const receiver = callOf(call.owner)
  if (receiver && !receiver.owner && isExpect(receiver.name)) return receiver
  if (ts.isPropertyAccessExpression(call.owner ?? call.node) && call.owner.name.text === 'not') {
    const inner = callOf(call.owner.expression)
    if (inner && !inner.owner && isExpect(inner.name)) return inner
  }
}

function locate(node, owner, graph, inputs, depth = 6, direct = false) {
  if (!node || depth <= 0) return
  const read = node => graph.value(inputs.get(identifier(node)) ?? node)
  const nested = node => locate(node, owner, graph, inputs, depth - 1, direct)
  if (ts.isNonNullExpression(node)) return nested(node.expression)
  if (ts.isElementAccessExpression(node)) {
    const [base, name, ...rest] = pathOf(node.expression)
    const map = base === 'this' && !rest.length && namedMember(owner, name)?.initializer
    const key = literal(read(node.argumentExpression))
    if (!map || !ts.isObjectLiteralExpression(map) || typeof key !== 'string') return
    const entries = map.properties.filter(ts.isPropertyAssignment)
    if (entries.length !== map.properties.length) return
    const keys = entries.map(entry => {
      const property = entry.name
      return ts.isComputedPropertyName(property) ? literal(read(property.expression)) : identifier(property) ?? literal(property)
    })
    if (keys.some(key => typeof key !== 'string') || new Set(keys).size !== keys.length) return
    return nested(entries[keys.indexOf(key)]?.initializer)
  }
  const query = callOf(node)
  if (query && ['filter', 'first', 'last', 'nth'].includes(query.name)) return direct ? undefined : nested(query.owner)
  const label = literal(read(query?.args[0]))
  if (query && targets.has(query.name) && typeof label === 'string') {
    const parent = nested(query.owner)
    const ancestors = parent?.kind === 'getByTestId' ? [...(parent.ancestors ?? []), parent.label] : parent?.ancestors
    return { kind: query.name, label, ...(query.name === 'getByRole' ? { name: literal(property(query.args[1], 'name')) } : {}),
      ...(ancestors?.length ? { ancestors } : {}) }
  }
  const [base, field, ...rest] = pathOf(query?.owner ?? node)
  if (base === 'this' && !query && field && !rest.length) return nested(namedMember(owner, field)?.initializer)
  if (query && base === 'this' && !field) {
    const locator = callable(namedMember(owner, query.name)?.initializer)
    const param = identifier(locator?.parameters[0]?.name)
    const expression = locator?.body
    if (!param || !expression) return
    const value = literal(read(query.args[0]))
    if (value === undefined) return
    const argument = inputs.get(identifier(query.args[0])) ?? query.args[0]
    const selected = ts.isConditionalExpression(expression) && identifier(expression.condition) === param
      ? value ? expression.whenTrue : expression.whenFalse : expression
    return locate(selected, owner, graph, new Map([...inputs, [param, argument]]), depth - 1, direct)
  }
  const resolved = identifier(node) && read(node)
  if (resolved) return nested(resolved)
}

function routeEvidence(call, receiver, graph, routes, depth = 0, inputs = new Map(), installedAt = call.node) {
  if (depth > 4) return
  const page = expr => pathOf(expr).join('.') === receiver
  const read = node => graph.value(inputs.get(identifier(node)) ?? node)
  if (call.name === 'route' && page(call.owner)) {
    const handler = callable(call.args[1]), route = read(call.args[0]) ?? call.args[0]
    const predicate = callable(route), url = identifier(predicate?.parameters[0]?.name)
    const condition = body(predicate)[0]
    const address = condition && ts.isReturnStatement(condition) ? condition.expression : condition
    let pattern = literal(route)
    if (route && ts.isRegularExpressionLiteral(route)) pattern = route.text
    if (address && ts.isBinaryExpression(address) && address.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      url && pathOf(address.left).join('.') === `${url}.pathname`) pattern = literal(address.right)
    const regex = callOf(address)
    if (regex?.name === 'test' && regex.owner && ts.isRegularExpressionLiteral(regex.owner) &&
      url && pathOf(regex.args[0]).join('.') === `${url}.pathname`) pattern = regex.owner.text
    if (!handler || typeof pattern !== 'string' || pattern.length > 512) return
    const responder = identifier(handler.parameters[0]?.name)
    const replies = within(handler.body, ts.isCallExpression, true).map(callOf)
      .filter(c => responder && c && identifier(c.owner) === responder && ['fulfill', 'abort'].includes(c.name) &&
        (ts.isAwaitExpression(c.node.parent) || ts.isReturnStatement(c.node.parent) || c.node === handler.body))
    const pending = nonCompletingRoute(graph, handler)
    if ((!responder || !replies.length) && !pending) return
    const methods = within(handler.body, ts.isBinaryExpression, true).flatMap(n => {
      if (callOf(n.left)?.name !== 'method') return []
      const method = literal(read(n.right))
      return typeof method === 'string' && /^[A-Z]+$/.test(method) ? [method] : []
    })
    const fixtureInputNames = installedAt.arguments.slice(1).flatMap(arg =>
      within(arg, ts.isCallExpression, true).map(callOf).map(input => input?.name).filter(Boolean).slice(0, 12))
    const counters = routeCounter(call, handler)
    const responses = replies.slice(0, 4).map(reply => {
      const options = reply.args[0], payload = property(options, 'json') ?? callOf(property(options, 'body'))?.args[0]
      const data = read(payload)
      const strings = data ? within(data, ts.isStringLiteral, true).map(s => s.text).filter(s => s.length >= 5).slice(0, 20) : []
      return { ...ref(reply.node), operation: reply.name, status: literal(read(property(options, 'status'))), strings }
    })
    if (pending) responses.push({ ...ref(pending), operation: 'pending', status: undefined, strings: [] })
    routes.push({ ...ref(call.node), setup: ref(installedAt), route: pattern, methods: [...new Set(methods)], fixtureInputNames, responses, counters })
    return
  }
  if (call.owner) return
  const helper = callable(graph.value(call.node.expression))
  if (!helper) return
  const arg = call.args.findIndex(page)
  const capturesPage = helper.getSourceFile() === call.node.getSourceFile() && helper.pos < call.node.pos &&
    ts.findAncestor(helper.parent, n => ts.isFunctionLike(n) && call.node.pos > n.pos && call.node.end < n.end)
  const parameter = arg < 0 && capturesPage ? receiver : identifier(helper.parameters[arg]?.name)
  if (!parameter) return
  const bindings = new Map(capturesPage ? inputs : [])
  for (const [index, param] of helper.parameters.entries()) {
    const supplied = inputs.get(identifier(call.args[index])) ?? call.args[index] ?? param.initializer
    if (identifier(param.name)) bindings.set(identifier(param.name), supplied)
    else if (ts.isObjectBindingPattern(param.name))
      for (const part of param.name.elements) {
        const value = property(graph.value(supplied), identifier(part.propertyName ?? part.name)) ?? part.initializer
        if (identifier(part.name)) bindings.set(identifier(part.name), value)
      }
  }
  const inspect = nested => routeEvidence(nested, parameter, graph, routes, depth + 1, bindings, installedAt)
  executed(helper, () => false, inspect)
  // Follow a conditional setup only when an explicitly supplied option selects it.
  for (const statement of body(helper)) {
    if (!ts.isIfStatement(statement) || !ts.isBlock(statement.thenStatement)) continue
    const option = bindings.get(identifier(statement.expression))
    const enabled = option && (ts.isArrayLiteralExpression(option) || ts.isObjectLiteralExpression(option) || literal(option) === true)
    if (enabled) executed({ body: statement.thenStatement }, () => false, inspect)
  }
}

function family(subject) {
  const leaf = subject.label.replace(/--(?:content|input|label|title|validation)$/, '')
  return subject.kind === 'getByTestId' && renderedId.test(leaf) ? leaf : undefined
}

function browserFacts(registration, fn, graph, caseInput = new Map()) {
  const fixtures = graph.fixtureClasses(registration)
  const binding = fn.parameters[0]?.name
  if (!fixtures || !binding || !ts.isObjectBindingPattern(binding)) return
  const classes = new Map(), pages = new Set()
  for (const element of binding.elements) {
    const key = identifier(element.propertyName ?? element.name), name = identifier(element.name)
    if (!key || !name || element.initializer || element.dotDotDotToken) continue
    if (key === 'page' && !fixtures.has('page')) pages.add(name)
    const cls = fixtures.get(key)
    if (cls) classes.set(name, cls)
  }
  const test = registration.expression.getText().split('.')[0]
  const isStep = call => call.name === 'step' && pathOf(call.owner).join('.') === test
  if (within(fn.body, ts.isCallExpression, true).some(n => {
    const call = callOf(n)
    return call && pathOf(call.owner).join('.') === test && ['skip', 'fixme'].includes(call.name)
  })) return
  // Limit each trace to explicit fixture classes, named functions, and awaited calls.
  const trace = [], routes = []
  let budget = 220
  const routeOf = node => {
    const value = literal(node)
    const path = typeof value === 'string' ? value : node && ts.isTemplateExpression(node) ? node.head.text : undefined
    return path?.split(/[?#]/, 1)[0].replace(/(?<=.)\/+$/, '')
  }
  function receiverPath(node, depth = 0) {
    const parts = pathOf(node)
    if (!parts.length || depth > 3 || parts[0] === 'this' || classes.has(parts[0])) return parts
    let base = node
    while (ts.isPropertyAccessExpression(base)) base = base.expression
    const resolved = graph.value(base, 8, false)
    const origin = resolved && receiverPath(resolved, depth + 1)
    return origin?.length ? [...origin, ...parts.slice(1)] : parts
  }
  function method(call, cls) {
    const [root, ...fields] = receiverPath(call.owner)
    let target = root === 'this' ? cls : classes.get(root)
    for (const field of fields) {
      const init = namedMember(target, field)?.initializer
      target = init && ts.isNewExpression(init) ? graph.value(init.expression) : undefined
      if (!target || !ts.isClassDeclaration(target)) return
    }
    const definition = callable(namedMember(target, call.name))
    if (definition) return { target, definition }
  }
  function run(fn, step, visit, inputs) {
    const evaluate = expression => literal(graph.value(inputs.get(identifier(expression)) ?? expression))
    const snapshot = expression => {
      const observed = callOf(expression)
      return observed?.name === 'toMatchSnapshot' && Boolean(matchCall(observed, name => graph.isExpect(observed.node, name)))
    }
    executed(fn, step, visit, evaluate, snapshot, (left, right) => {
      if (!caseInput.size) return true
      const route = routeOf(graph.value(left))
      return Boolean(route && route === routeOf(graph.value(right)))
    })
  }
  function visit(call, cls, root = call, depth = 0, inputs = new Map()) {
    if (depth > 5 || --budget <= 0) return
    const receiver = pathOf(call.owner).join('.')
    for (const page of pages) routeEvidence(call, page, graph, routes)
    if (depth === 0 && pages.has(receiver) && call.name === 'route') return
    const entry = method(call, cls)
    if (entry) {
      const origin = c => c.name === 'step' && Boolean(c.owner)
      if (depth === 0) {
        const eventName = literal(graph.value(call.args[0])), count = literal(graph.value(call.args[1]))
        if (typeof eventName === 'string' && typeof count === 'number' && Number.isInteger(count) && count >= 0 &&
          /^[a-z][a-z0-9_]*_[a-z0-9_]+$/.test(eventName)) {
          const signals = within(entry.definition.body, ts.isCallExpression).map(callOf)
          const observer = signals.find(c => c && c.name === 'toBe' &&
            identifier(c.args[0]) === identifier(entry.definition.parameters[1]?.name) &&
            matchCall(c, name => graph.isExpect(c.node, name)))
          const measured = observer && matchCall(observer, name => graph.isExpect(observer.node, name))
          const read = callOf(graph.value(measured?.args[0]))
          const eventInput = identifier(entry.definition.parameters[0]?.name)
          const sink = read && eventInput && read.args.some(a => identifier(a) === eventInput) && method(read, entry.target)?.definition
          if (observer && sink && within(sink.body, ts.isCallExpression).some(n => callOf(n)?.name === 'postDataJSON'))
            trace.push({ op: 'event-count', name: eventName, count, call: root.node, leaf: observer.node, sink })
        }
      }
      const args = new Map()
      for (const [index, param] of entry.definition.parameters.entries()) {
        const arg = inputs.get(identifier(call.args[index])) ?? call.args[index] ?? param.initializer
        if (identifier(param.name)) args.set(identifier(param.name), arg)
        else if (ts.isObjectBindingPattern(param.name))
          for (const field of param.name.elements)
            if (identifier(field.name)) args.set(identifier(field.name), property(graph.value(arg), identifier(field.propertyName ?? field.name)))
      }
      run(entry.definition, origin, nested => visit(nested, entry.target, root, depth + 1, args), args)
      return
    }
    const isExpect = name => graph.isExpect(call.node, name)
    const polled = call.name === 'toPass' && matchCall(call, isExpect)
    const polling = callable(polled?.args?.[0])
    if (polling) {
      run(polling, isStep, nested => visit(nested, cls, root, depth + 1, inputs), inputs)
      return
    }
    const expectation = checks.has(call.name) && matchCall(call, isExpect)
    const snap = call.name === 'toMatchSnapshot' && matchCall(call, isExpect)
    const read = snap?.args?.[0]
    const html = read && ts.isAwaitExpression(read) && callOf(read.expression)
    const subject = locate(expectation ? expectation.args[0] : html?.name === 'innerHTML' ? html.owner : call.owner,
      cls, graph, inputs, 6, caseInput.size > 0)
    if ((expectation || html?.name === 'innerHTML') && subject) {
      trace.push({ op: 'assert', matcher: call.name, subject, call: root.node, leaf: call.node,
        receiver: pathOf(root.owner)[0],
        expected: literal(graph.value(inputs.get(identifier(call.args[0])) ?? call.args[0])),
        hidden: call.name === 'toBeHidden' || ts.isPropertyAccessExpression(call.owner) && call.owner.name.text === 'not' ||
          literal(graph.value(inputs.get(identifier(property(call.args[0], 'visible'))) ?? property(call.args[0], 'visible'))) === false })
    } else if (act.has(call.name) && subject) {
      trace.push({ op: call.name, subject, call: root.node, leaf: call.node,
        fixture: identifier(classes.get(pathOf(root.owner)[0])?.name),
        value: literal(graph.value(inputs.get(identifier(call.args[0])) ?? call.args[0])) })
    } else if (movement.has(call.name) || native.has(call.name) || call.name === 'waitForResponse') {
      const node = graph.value(call.args[0])
      const value = literal(node)
      trace.push({ op: call.name, call: root.node, leaf: call.node, value, route: routeOf(node), receiver: pathOf(root.owner)[0] })
    } else if (caseInput.size && act.has(call.name)) {
      trace.push({ op: call.name, call: root.node, leaf: call.node })
    }
  }
  for (let scope = registration.parent; scope; scope = scope.parent) {
    if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) continue
    for (const stmt of scope.statements) {
      const hook = ts.isExpressionStatement(stmt) && callOf(stmt.expression)
      if (!hook || pathOf(hook.owner).join('.') !== test) continue
      if (hook.name === 'use' && property(graph.value(hook.args[0]), 'page')) return
      if (['skip', 'fixme'].includes(hook.name) && (!hook.args.length || literal(hook.args[0]) === true)) return
      if (!['beforeEach', 'beforeAll'].includes(hook.name)) continue
      const cb = callable(hook.args.at(-1)), hookBinding = cb?.parameters[0]?.name
      if (!cb || !hookBinding || !ts.isObjectBindingPattern(hookBinding) || fixtures.has('page')) continue
      for (const part of hookBinding.elements) {
        const page = identifier(part.name)
        if ((identifier(part.propertyName) ?? page) === 'page')
          executed(cb, isStep, call => routeEvidence(call, page, graph, routes))
      }
    }
  }
  run(fn, isStep, call => visit(call, undefined, call, 0, caseInput), caseInput)
  if (budget <= 0) return
  return { trace, routes, registration, fn }
}

const assertionRef = entry => {
  const { ancestors, ...selector } = entry.subject
  return { ...ref(entry.call), implementation: ref(entry.leaf), selector, matcher: entry.matcher,
    ...(entry.hidden ? { hidden: true } : {}) }
}
const draft = (pattern, toLayer, evidence, requirement, preserve) => ({
  fromLayer: 'e2e', toLayer, reviewOnly: true,
  evidence: { pattern, scope: 'assertion', ...evidence }, requirement, preserve,
})

function mockedUi(facts, assertions, browserBoundary) {
  if (browserBoundary) return
  for (const assertion of assertions) {
    const line = ref(assertion.call).line
    const routes = facts.routes.filter(route => {
      if (route.setup.path === ref(assertion.call).path && route.setup.line > line) return false
      const pathname = route.route.replace(/^\*\*(?=\/)/, '')
      if (/^\/[\w/-]+$/.test(pathname) && facts.trace.some(step => step.op === 'goto' &&
        step.call.pos <= assertion.call.pos && typeof step.value === 'string' &&
        step.value.split(/[?#]/, 1)[0] === pathname)) return false
      if (typeof assertion.expected === 'string' && route.responses.some(reply => reply.strings.includes(assertion.expected))) return true
      if (assertion.subject.kind === 'locator') return false
      if (related(route.route, assertion.subject.label) || related(route.route, assertion.expected)) return true
      const names = route.fixtureInputNames.join(' ').replace(/([a-z])([A-Z])/g, '$1 $2')
      if (words(names).filter(word => words(assertion.subject.label).includes(word)).length >= 2) return true
      return facts.trace.some(step => step.op === 'goto' && step.call.pos < assertion.call.pos &&
        related(step.value, route.route) && related(step.value, assertion.subject.label))
    })
    if (routes.length) return draft('mocked-route-render', 'integration', { assertion: assertionRef(assertion), routes: routes.slice(0, 4).map(({ counters, ...route }) => ({ ...route,
      responses: route.responses.map(({ strings, ...response }) => response) })) },
      'Confirm which intercepted response drives this assertion. Exercise the same response through the real request adapter.',
      'Keep navigation, real writes, and any request or native browser behavior outside this assertion.')
  }
}

function eventReview(facts, graph) {
  const event = facts.trace.find(step => step.op === 'event-count')
  if (!event) return
  const callback = callable(ts.findAncestor(facts.registration.parent, n => Boolean(callable(n)) && callOf(n.parent)?.name === 'forEach'))
  const loop = callback && callOf(callback.parent)
  const values = loop && graph.value(loop.owner)
  const variants = values && ts.isArrayLiteralExpression(values) && values.elements.length <= 30
    ? values.elements.map(item => literal(graph.value(property(item, 'name')))).filter(name => typeof name === 'string') : []
  if (loop) {
    if (!variants.length || variants.length !== values.elements.length) return
    const param = callback.parameters[0]?.name
    if (!param || !ts.isObjectBindingPattern(param)) return
    let action
    executed(facts.fn, () => false, call => {
      if (call.node.pos >= event.call.pos || call.owner) return
      const binding = param.elements.find(field => identifier(field.name) === call.name)
      const key = binding && identifier(binding.propertyName ?? binding.name)
      if (key && values.elements.every(item => callable(graph.value(property(item, key))))) action = call.node
    })
    if (!action) return
  }
  return draft('event-delivery-assertion', 'integration', {
    assertion: ref(event.call), observer: ref(event.leaf), requestReader: ref(event.sink), event: event.name, count: event.count,
    ...(variants.length ? { variants, cases: ref(values) } : {}),
  }, 'Exercise the event trigger, payload, and count at the application boundary for each input.',
  'Keep a representative browser test that checks actual delivery through the SDK.')
}

export function browserPlacement(read, resolve, guard, importers) {
  const graph = browserSource(read, resolve, guard, importers), found = [], repeats = new Map(), formChecks = [], variantChecks = []
  function add(test, review) { found.push({ ...test, ...review }) }
  function index(test, registration, fn) {
    const facts = browserFacts(registration, fn, graph)
    if (!facts) return
    const table = caseInputs(registration, fn, graph)
    if (table) variantChecks.push({ test, registration, fn, table })
    const assertions = facts.trace.filter(step => step.op === 'assert')
    const nativeBoundary = facts.trace.some(step => native.has(step.op) && !['evaluate', 'evaluateAll'].includes(step.op))
    const event = eventReview(facts, graph)
    if (event) add(test, event)
    const mock = mockedUi(facts, assertions, nativeBoundary)
    if (mock) add(test, mock)
    if (nativeBoundary) return
    const counter = reviewMockedRequestCount(facts, graph)
    if (counter) add(test, draft('mocked-request-count', 'integration', counter,
      'Verify the cited request-count assertion against the same controlled network failure.',
      'Keep the browser check that navigation and the real page work while the dependency fails.'))
    for (const assertion of assertions) {
      const preceding = facts.trace.slice(0, facts.trace.indexOf(assertion))
      if (assertion.matcher === 'toBeVisible' && !assertion.hidden && assertion.subject.kind === 'locator' &&
          /\bvalidation\b/.test(assertion.subject.label)) {
        const actions = preceding.filter(step => act.has(step.op))
        const [fill, click] = actions.slice(-2)
        if (fill?.op === 'fill' && click?.op === 'click') formChecks.push({ test, fill, click, assertion })
      }
      const id = family(assertion.subject)
      if (!id) continue
      const recent = preceding.findLast(step => act.has(step.op))
      const locator = recent?.op === 'hover' && family(recent.subject)
      const key = `${id}#${assertion.matcher}`
      if (!repeats.has(key)) repeats.set(key, [])
      repeats.get(key).push({ test, assertion, id, locator, facts, recent, preceding })
    }
  }
  function rows() {
    for (const { test, fill, click, assertion } of formChecks) {
      const trace = traceBrowserValidation(graph, fill, click, assertion)
      if (!trace) continue
      const local = trace.decision === 'client-rejects'
      add(test, draft('validation-decision', local ? 'component' : 'integration', {
        assertion: assertionRef(assertion), inputAction: ref(fill.call), submitAction: ref(click.call), trace,
      }, local ? 'Repeat this input and validation with the component. Assert that the submit guard prevents the request.' :
        'Check this input against the service endpoint and check how the component renders the returned error.',
      'Keep an independent successful submit and any real service or persistence coverage.'))
    }
    const seen = new Set(found.map(row => `${row.path}:${row.cases[0].line}`))
    const localReviews = new Map()
    for (const entries of repeats.values()) {
      for (const { test, assertion, id, locator, facts, recent, preceding } of entries) {
        guard()
        const key = `${test.path}:${test.cases[0].line}`
        if (seen.has(key)) continue
        const renders = graph.selectors.get(id) ?? graph.selectors.get(assertion.subject.label)
        if (renders?.length !== 1) continue
        const element = graph.renderedElements(graph.selectors.has(id) ? id : assertion.subject.label)[0]
        const staticLink = element && attr(element, 'href') && !recent &&
          facts.trace.filter(step => step.op === 'goto').length === 1 &&
          !facts.trace.some(step => step.op === 'reload' || step.op === 'waitForResponse')
        const peers = locator && entries.filter(entry =>
          entry.test.path !== test.path && entry.locator === locator)
        const conditional = element && assertion.hidden && !recent &&
          facts.trace.filter(step => step.op === 'goto').length === 1 &&
          ts.findAncestor(element.parent, node => ts.isConditionalExpression(node) ||
            ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        if (!staticLink && !conditional && !peers?.length) {
          if (!recent) continue
          const position = preceding.indexOf(recent)
          if (preceding.slice(position + 1).some(step => movement.has(step.op))) continue
          const before = preceding.slice(0, position).some(step => step.op === 'assert' && !step.hidden && family(step.subject) === id)
          const dismissal = before && dialogDismissal(graph, assertion, recent, id)
          const interaction = dismissal || traceLocalRender(graph, assertion, recent, id)
          if (!interaction || preceding.length < (localReviews.get(key)?.position ?? -1)) continue
          localReviews.set(key, { test, position: preceding.length,
            review: draft(dismissal ? 'dialog-dismissal' : 'local-render-transition', 'component', {
              assertion: assertionRef(assertion), action: ref(recent.call), ...interaction,
            }, dismissal ? 'Exercise the dialog action and its close callback with a seeded error or result.' :
              'Exercise this control with equivalent data and assert the resulting rendered state.',
            'Keep live request outcomes, browser navigation, and the wiring that supplies data to this component.') })
          continue
        }
        seen.add(key)
        add(test, draft(staticLink ? 'rendered-link-check' : conditional ? 'conditional-render-check' : 'shared-rendered-check', 'component', {
          assertion: assertionRef(assertion), render: renders[0],
          ...(peers?.length ? { interaction: ref(recent.call), peers: peers.slice(0, 5).map(peer => ref(peer.assertion.call)) } : {}),
        }, 'Render the owning component with equivalent input and repeat the cited check.',
        'Keep distinct route, service, and user-state wiring in the browser or at its owning boundary.'))
      }
    }
    for (const [key, { test, review }] of localReviews) if (!seen.has(key)) add(test, review)
    for (const { test, registration, fn, table } of variantChecks) {
      guard()
      const traces = table.inputs.map(value => browserFacts(registration, fn, graph, new Map([[table.name, value]])))
      const evidence = repeatedVariantRender(table, traces, graph, variantBoundaries, assertionRef)
      if (evidence) add(test, draft('repeated-variant-render', 'component', evidence,
        'Seed each cited variant in the shared component and repeat the visibility checks in its two render contexts.',
        'Keep live state setup and delivery, page wiring, and any separate modal or navigation checks.'))
    }
    return found
  }
  return { index, rows, renderIds: graph.renderIds }
}
