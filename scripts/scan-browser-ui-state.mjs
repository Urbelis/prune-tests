import ts from 'typescript'
import { attr, identifier, jsxTag, literal } from './trace-client-jsx.mjs'
import { reactStateBindings } from './trace-client-field.mjs'
import { callable, callOf, property, ref, renderId, within } from './scan-browser-source.mjs'

const variableName = fn => identifier(fn?.name ?? fn?.parent?.name)
const component = node => callable(ts.findAncestor(node?.parent, part => Boolean(callable(part)) && /^[A-Z]/.test(variableName(part) ?? '')))
const enclosing = node => callable(ts.findAncestor(node?.parent, part => Boolean(callable(part))))
const inputProp = (owner, name) => {
  const bound = owner?.parameters[0]?.name
  if (!bound || !ts.isObjectBindingPattern(bound)) return
  const member = bound.elements.find(part => !part.dotDotDotToken && identifier(part.name) === name)
  return identifier(member?.propertyName ?? member?.name)
}
function identifierOfGuard(node) {
  const bang = n => n && ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken ? n.operand : undefined
  return identifier(node) ?? identifier(bang(bang(node)))
}

function stateSources(graph, node, value, depth = 0) {
  if (depth > 4) return []
  const name = identifierOfGuard(value), owner = component(node)
  if (!name || !owner?.body || !ts.isBlock(owner.body)) return []
  const state = reactStateBindings(owner, owner.getSourceFile(), true).find(state => state.name === name)
  if (state) return [{ owner, state }]
  const propName = inputProp(owner, name)
  if (!propName) return []
  return graph.jsxCallers(owner).flatMap(caller => stateSources(graph, caller, attr(caller, propName), depth + 1))
}

function clickBindings(graph, node, depth = 0) {
  if (depth > 5) return []
  const owner = component(node)
  const fn = enclosing(node)
  if (!owner || !fn) return []
  for (let part = node; part && part !== fn; part = part.parent) {
    const opening = ts.isJsxElement(part) ? part.openingElement : jsxTag(part) ? part : undefined
    const onClick = opening && attr(opening, 'onClick')
    if (onClick) return resolveHandler(graph, opening, onClick, depth)
  }
  // Walk from markup returned by a local render helper to its actual JSX call sites.
  if (fn !== owner) {
    const helper = variableName(fn)
    const calls = helper && within(owner.body, ts.isCallExpression).filter(call =>
      identifier(call.expression) === helper && call.arguments.length === 0 && ts.isJsxExpression(call.parent))
    if (calls?.length) return calls.flatMap(call => clickBindings(graph, call, depth + 1))
  }
  // A leaf component can place its text inside a button provided by its caller.
  return graph.jsxCallers(owner).flatMap(caller => clickBindings(graph, caller, depth + 1))
}

function resolveHandler(graph, node, expression, depth) {
  if (depth > 5) return []
  const handler = callable(graph.value(expression))
  if (handler) return [{ node, handler }]
  const owner = component(node), propName = inputProp(owner, identifier(expression))
  if (!propName) return []
  return graph.jsxCallers(owner).flatMap(caller => resolveHandler(graph, caller, attr(caller, propName), depth + 1))
}

function handlerEffect(graph, handler, state, depth = 0) {
  if (depth > 3 || handler.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    handler.parameters.some(param => identifier(param.name) === state.setter) ||
    within(handler.body, ts.isVariableDeclaration, true).some(decl => identifier(decl.name) === state.setter)) return
  const calls = within(handler.body, ts.isCallExpression, true).map(callOf).filter(Boolean)
  if (calls.some(call => /^(?:fetch|request|navigate|redirect|assign|reload|pushState|replaceState|submit)$/.test(call.name))) return
  const transition = calls.find(call => !call.owner && call.name === state.setter)
  if (transition) {
    const next = transition.args[0], update = callable(next), param = identifier(update?.parameters[0]?.name)
    const toggles = param && update?.body && ts.isPrefixUnaryExpression(update.body) &&
      update.body.operator === ts.SyntaxKind.ExclamationToken && identifier(update.body.operand) === param
    const event = identifier(handler.parameters[0]?.name)
    const preventsLink = event && calls.some(call => call.name === 'preventDefault' && call.node.pos < transition.node.pos &&
      identifier(call.owner) === event)
    return { transition: transition.node, next: literal(next), toggles, preventedEvent: preventsLink ? event : undefined, argument: next }
  }
  for (const call of calls) {
    if (call.owner) continue
    const helper = callable(graph.value(call.node.expression))
    if (helper && component(helper) === component(handler)) {
      const effect = handlerEffect(graph, helper, state, depth + 1)
      if (effect) {
        const substitute = name => name && call.args[helper.parameters.findIndex(param => identifier(param.name) === name)]
        return {
          ...effect,
          preventedEvent: effect.preventedEvent && identifier(substitute(effect.preventedEvent)),
          argument: substitute(identifier(effect.argument)) ?? effect.argument,
        }
      }
    }
  }
}

const link = subject => subject.kind === 'getByRole' && subject.label === 'link' ||
  subject.kind === 'getByText' && /^https?:\/\/[^\s]+$/.test(subject.label) ||
  subject.kind === 'locator' && /(?:^|[ >])a(?:\[.+\])?$/.test(subject.label)

function inControlScope(graph, action, ancestors) {
  if (!ancestors?.length) return true
  const ids = ancestors.map(id => graph.selectors.has(id) ? id : id.replace(/--content$/, ''))
  function visit(owner, remaining, trail) {
    if (!owner || trail.length > 3 || trail.includes(owner)) return false
    const rendered = new Set(within(owner.body, jsxTag).map(renderId))
    const missing = remaining.filter(id => !rendered.has(id))
    return !missing.length || graph.jsxCallers(owner).some(caller => visit(component(caller), missing, [...trail, owner]))
  }
  return visit(component(action), ids, [])
}

export function traceLocalRender(graph, assertion, trigger, id) {
  if (!trigger || trigger.op !== 'click' || assertion.hidden) return
  const snapshot = assertion.matcher === 'toMatchSnapshot'
  if (!snapshot && assertion.matcher !== 'toBeVisible') return
  const actionId = trigger.subject.kind === 'getByTestId' ? trigger.subject.label : undefined
  const isLink = link(trigger.subject)
  if (!actionId && !isLink) return
  const origins = graph.renderedElements(id)
  if (origins.length !== 1) return
  const [output] = origins
  const dependencies = snapshot && ts.isJsxOpeningElement(output)
    ? within(output.parent, node => ts.isConditionalExpression(node)).map(node => node.condition)
    : ['show', 'open', 'isOpen', 'isVisible'].map(name => attr(output, name)).filter(Boolean)
  const candidates = []
  for (const dep of dependencies) {
    for (const { owner, state } of stateSources(graph, output, dep)) {
      const actions = isLink
        ? within(owner.body, jsxTag).filter(tag => identifier(tag.tagName) === 'a' && attr(tag, 'href') && attr(tag, 'onClick'))
        : graph.renderedElements(actionId).filter(action => inControlScope(graph, action, trigger.subject.ancestors))
      for (const action of actions) {
        for (const binding of clickBindings(graph, action)) {
          if (component(binding.handler) !== owner) continue
          const effect = handlerEffect(graph, binding.handler, state)
          if (!effect) continue
          const opens = effect.next === true || (effect.toggles && state.initial === false)
          const href = attr(action, 'href')
          const intercepts = isLink && effect.preventedEvent === identifier(binding.handler.parameters[0]?.name) &&
            effect.preventedEvent && identifier(effect.argument) && identifier(effect.argument) === identifier(href)
          if (isLink ? !intercepts : !opens) continue
          candidates.push({ action, handler: binding.handler, transition: effect.transition })
        }
      }
    }
  }
  if (!candidates.length || new Set(candidates.map(candidate => candidate.handler)).size !== 1) return
  const controls = [...new Set(candidates.map(candidate => candidate.action))]
  const [chosen] = candidates
  return { render: ref(output), handler: ref(chosen.handler), transition: ref(chosen.transition),
    ...(controls.length > 1 ? { controls: controls.map(ref) } : { control: ref(chosen.action) }),
    ...(trigger.subject.ancestors?.length ? { controlScope: trigger.subject.ancestors } : {}) }
}

export function dialogDismissal(graph, assertion, trigger, id) {
  if (!assertion.hidden || trigger?.op !== 'click' || trigger.subject.kind !== 'getByTestId') return
  const elements = graph.renderedElements(id)
  if (elements.length !== 1) return
  const [dialog] = elements, actions = attr(dialog, 'actions'), owner = component(dialog)
  if (!actions || !ts.isArrayLiteralExpression(actions) || !owner || !inputProp(owner, identifier(attr(dialog, 'show')))) return
  const matches = actions.elements.filter(action => literal(property(action, 'testId')) === trigger.subject.label)
  if (matches.length !== 1) return
  const action = matches[0], callback = inputProp(owner, identifier(property(action, 'callback')))
  if (!callback) return
  // Check that the component's caller wires the asserted dismissal to a real callback.
  const callers = graph.jsxCallers(owner)
  const handlers = callers.map(node => callable(graph.value(attr(node, callback))))
  if (!handlers.length || handlers.length > 5 || handlers.some(handler => !handler)) return
  return { render: ref(dialog), control: ref(action), handlers: [...new Set(handlers)].map(ref) }
}
