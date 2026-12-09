import ts from 'typescript'
import { attr, attributeNames, element, identifier, jsxTag, line, literal, matches, selectorInfo, tag, unknown, unwrap, walk } from './trace-client-jsx.mjs'
import { nativeField, readFieldValue, wrappedComponent } from './trace-client-field.mjs'
import { traceClientHandler } from './trace-client-handler.mjs'

// A component test can supply the ordinary enabled widget with no overriding props.
function fixtureProps(owner) {
  const values = new Map()
  const pattern = owner.parameters[0]?.name
  if (pattern && ts.isObjectBindingPattern(pattern)) {
    for (const p of pattern.elements) {
      if (!ts.isIdentifier(p.name)) return
      values.set(p.name.text, p.dotDotDotToken ? Object.create(null) :
        p.initializer ? literal(p.initializer) ?? unknown : undefined)
    }
  }
  return values
}

function returned(owner) {
  if (!owner?.body) return
  if (!ts.isBlock(owner.body)) return unwrap(owner.body)
  const statements = owner.body.statements
  if (statements.slice(0, -1).some(st => !ts.isVariableStatement(st) && !ts.isFunctionDeclaration(st) &&
      !ts.isExpressionStatement(st))) return
  const last = statements.at(-1)
  if (last && ts.isReturnStatement(last)) return unwrap(last.expression)
}

function ordinaryAncestor(node) {
  return /^[a-z]/.test(tag(node)) && !attributeNames(node).some(name =>
    !name || /^(?:hidden|inert|style|disabled|aria-hidden|aria-disabled|dangerouslySetInnerHTML|on[A-Z])/.test(name))
}

// Check that a JSX slot reaches one unconditional DOM position in the imported wrapper's own return.
function slotPosition(wrapper, name, resolveImport) {
  const owner = wrappedComponent(wrapper, resolveImport), root = returned(owner)
  const prop = owner?.parameters[0]?.name
  if (!root || !prop || !ts.isObjectBindingPattern(prop)) return
  const local = prop.elements.find(p => !p.dotDotDotToken && identifier(p.propertyName ?? p.name) === name)?.name
  if (!local || !ts.isIdentifier(local)) return
  const slot = local.text, slots = []
  function scan(child) {
    if (ts.isJsxExpression(child) && identifier(child.expression) === slot) slots.push(child)
    else if (ts.isJsxFragment(child) || (ts.isJsxElement(child) && ordinaryAncestor(child.openingElement))) {
      for (const c of child.children) scan(c)
    }
  }
  scan(root)
  return slots.length === 1 ? slots[0] : undefined
}

function visibleButton(node, root, resolveImport, read) {
  let child = element(node), callsite, slot
  while (child !== root) {
    const parent = child.parent
    if (!parent) return
    if (ts.isJsxAttribute(parent)) {
      if (callsite) return
      const name = identifier(parent.name)
      if (!name) return
      callsite = parent.parent.parent
      if (!jsxTag(callsite)) return
      slot = slotPosition(callsite, name, resolveImport)
      if (!slot) return
      // An unknown spread after the slot can replace the button.
      if (callsite.attributes.properties.slice(callsite.attributes.properties.indexOf(parent) + 1).some(p =>
        ts.isJsxSpreadAttribute(p) && (read(p.expression) === unknown ||
          Object.hasOwn(read(p.expression) ?? {}, name)))) return
      child = element(callsite)
      continue
    }
    if (ts.isJsxElement(parent)) {
      if (!ordinaryAncestor(parent.openingElement)) return
    } else if (!ts.isJsxExpression(parent) && !ts.isParenthesizedExpression(parent) && !ts.isJsxFragment(parent)) return
    child = parent
  }
  return {callsite, slot}
}

export function widgetTraces(source, owner, tags, states, interaction, resolveImport) {
  const rows = []
  if (interaction.action !== 'click' || interaction.control.kind !== 'getByRole' || interaction.control.role !== 'button') return rows
  const root = returned(owner), fixture = fixtureProps(owner)
  if (!root || !fixture || !ts.isBlock(owner.body)) return rows
  for (const state of states.filter(s => typeof s.initial === 'boolean')) {
    const reader = value => expression => readFieldValue(expression, new Map([...fixture, [state.name, value]]), resolveImport)
    const before = reader(state.initial)
    for (const node of tags.filter(t => tag(t) === 'button')) {
      if (!matches(selectorInfo(node, tags, before), interaction.control)) continue
      // Keep ambiguous or opaque matching buttons visible to the caller's uniqueness check.
      const candidate = {path: source.fileName, controlLine: line(source, node), pos: node.pos}
      rows.push(candidate)
      if (attributeNames(node).some(n => !n || ['hidden','inert','style','aria-hidden','aria-disabled','dangerouslySetInnerHTML'].includes(n) ||
          (/^on[A-Z]/.test(n) && n !== 'onClick'))) continue
      if (attr(node, 'disabled') && before(attr(node, 'disabled')) !== false && before(attr(node, 'disabled')) !== undefined) continue
      if (attributeNames(node).includes('disabled') && !attr(node, 'disabled')) continue
      const visible = visibleButton(node, root, resolveImport, before)
      const handler = attr(node, 'onClick')
      if (!visible || !handler || attr(node, 'form') || (literal(attr(node, 'type')) !== 'button' &&
          (visible.callsite || ts.findAncestor(node, p => ts.isJsxElement(p) && tag(p.openingElement) === 'form')))) continue
      const proof = traceClientHandler({source, handler, setter: state.setter, event: 'onClick', initialValue: state.initial,
        otherSetters: new Map(states.map(s => [s.setter, s.name])), resolveImport})
      if (!proof || proof.value !== !state.initial) continue
      const calls = new Set(proof.setterCalls.map(c => c.expression))
      let otherWriter = false
      walk(owner.body, n => { if (identifier(n) === state.setter && n !== state.binding && !calls.has(n)) otherWriter = true })
      if (otherWriter) continue
      const after = reader(proof.value), observation = interaction.observation
      let render
      if (observation.matcher === 'toBeVisible' && observation.kind === 'getByRole' && observation.role === 'button' &&
          matches(selectorInfo(node, tags, after), observation) &&
          !tags.some(t => matches(selectorInfo(t, tags, before), observation)) &&
          !tags.some(t => t !== node && matches(selectorInfo(t, tags, after), observation))) {
        const name = attr(node, 'aria-label')
        if (name && ts.isCallExpression(name) && name.arguments.length === 1 && ts.isObjectLiteralExpression(name.arguments[0])) {
          const id = name.arguments[0].properties.find(p => ts.isPropertyAssignment(p) && identifier(p.name) === 'id')
          if (id && ts.isPropertyAssignment(id) && before(id.initializer) === after(id.initializer)) continue
        }
        render = {path: source.fileName, line: line(source, name ?? node)}
      } else if (observation.matcher === 'toHaveAttribute' && observation.attribute === 'type') {
        const fields = visible.callsite ? [visible.callsite] : tags.filter(t => ['input','textarea'].includes(tag(t)) &&
          visibleButton(t, root, resolveImport, before))
        const observed = fields.map(f => nativeField(f, source, observation, resolveImport, after)).filter(Boolean)
        if (observed.length === 1 && observed[0].type === observation.value) {
          const prior = fields.map(f => nativeField(f, source, observation, resolveImport, before, observed[0])).filter(Boolean)
          if (prior.length === 1 && typeof prior[0].type === 'string' && prior[0].type !== observation.value) render = observed[0]
        }
      }
      if (render) candidate.trace = {path: candidate.path, controlLine: candidate.controlLine, handlerLine: proof.handlerLine, setterLine: proof.setterLine,
        rulePath: proof.rulePath, ruleLine: proof.ruleLine, renderLine: render.line,
        ...(render.requirements && {requirements: render.requirements}),
        ...(visible.slot && {slotPath: visible.slot.getSourceFile().fileName, slotLine: line(visible.slot.getSourceFile(), visible.slot)}),
        ...(render.path !== source.fileName ? {renderPath: render.path} : {})}
    }
  }
  return rows
}
