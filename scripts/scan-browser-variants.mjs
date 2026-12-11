import ts from 'typescript'
import { identifier, literal } from './trace-client-jsx.mjs'
import { body, callable, callOf, idTemplate, property, ref, within } from './scan-browser-source.mjs'

function fieldOf(pattern, name) {
  if (!pattern || !ts.isObjectBindingPattern(pattern)) return
  const field = pattern.elements.find(entry => identifier(entry.name) === name && !entry.initializer && !entry.dotDotDotToken)
  return field && (identifier(field.propertyName ?? field.name) ?? literal(field.propertyName))
}

export function caseInputs(registration, fn, graph) {
  const title = registration.arguments[0]
  if (!title || !ts.isTemplateExpression(title) || title.templateSpans.length !== 1) return
  const name = identifier(title.templateSpans[0].expression)
  if (!name) return
  const callback = callable(ts.findAncestor(registration.parent, node =>
    Boolean(callable(node)) && callOf(node.parent)?.name === 'forEach' && callOf(node.parent)?.args[0] === node))
  const loop = callback && callOf(callback.parent)
  const items = loop && graph.value(loop.owner)
  if (!items || !ts.isArrayLiteralExpression(items) || items.elements.length < 2 || items.elements.length > 20) return
  const param = callback.parameters[0]?.name
  let key = fieldOf(param, name)
  const row = identifier(param)
  for (const statement of body(callback)) {
    if (key || !row) break
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        statement.end > registration.pos) continue
    const binding = statement.declarationList.declarations.find(declaration => identifier(declaration.initializer) === row)
    key = fieldOf(binding?.name, name)
  }
  if (!key || within(fn, node => (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node)) && identifier(node.name) === name).length) return
  const inputs = items.elements.map(item => {
    const object = graph.value(item)
    if (!object || !ts.isObjectLiteralExpression(object) ||
        object.properties.some(entry => ts.isSpreadAssignment(entry) || ts.isComputedPropertyName(entry.name))) return
    if (object.properties.filter(entry => (identifier(entry.name) ?? literal(entry.name)) === key).length !== 1) return
    return graph.value(property(object, key))
  })
  const variants = inputs.map(literal)
  if (!variants.every(value => typeof value === 'string' && /^[-\w]+$/.test(value)) ||
      new Set(variants).size !== variants.length) return
  return { name, key, items, inputs, variants }
}

function twoSurfaces(facts, blocked) {
  if (!facts || facts.trace.some(step => blocked.has(step.op) || step.op === 'waitForResponse')) return
  const visits = facts.trace.filter(step => step.op === 'goto')
  if (visits.length !== 2 || !visits[0].route || !visits[1].route || visits[0].route === visits[1].route) return
  return visits.map((visit, index) => {
    const next = visits[index + 1]
    return { visit, checks: facts.trace.slice(facts.trace.indexOf(visit) + 1, next ? facts.trace.indexOf(next) : undefined)
      .filter(step => step.op === 'assert' && step.matcher === 'toBeVisible' && !step.hidden &&
        step.subject.kind === 'getByTestId' && !step.subject.ancestors?.length && step.receiver === visit.receiver) }
  })
}

function renderContexts(tag, graph) {
  const { input } = idTemplate(tag)
  if (!ts.isPropertyAccessExpression(input) || tag.attributes.properties.some(item => ts.isJsxSpreadAttribute(item))) return
  const component = callable(ts.findAncestor(tag, ts.isFunctionLike))
  const model = fieldOf(component?.parameters[0]?.name, identifier(input.expression))
  if (!model) return
  const callers = graph.jsxCallers(component).map(tag => ({ tag, props: fixedProps(tag, model, graph) }))
  for (const [index, { tag: first, props: firstProps }] of callers.entries()) {
    for (const { tag: second, props: secondProps } of callers.slice(index + 1)) {
      if (first.getSourceFile() === second.getSourceFile()) continue
      for (const [prop, value] of firstProps) {
        if (secondProps.has(prop) && secondProps.get(prop) !== value) return {
          rendererInput: `${model}.${input.name.text}`,
          contexts: [
            { ...ref(first), prop, value },
            { ...ref(second), prop, value: secondProps.get(prop) },
          ],
        }
      }
    }
  }
}

function fixedProps(tag, model, graph) {
  const props = new Map()
  const attributes = tag.attributes.properties
  if (attributes.some(item => !ts.isJsxAttribute(item)) ||
      !attributes.some(item => ts.isJsxAttribute(item) && identifier(item.name) === model && item.initializer)) return props
  for (const item of attributes) {
    if (!ts.isJsxAttribute(item)) continue
    const name = identifier(item.name)
    if (!name || name === model) continue
    const expression = item.initializer
    const value = expression ? literal(graph.value(ts.isJsxExpression(expression) ? expression.expression : expression)) : true
    if (typeof value === 'boolean' || typeof value === 'string') props.set(name, value)
  }
  return props
}

export function repeatedVariantRender(table, traces, graph, blocked, assertionRef) {
  const runs = traces.map(facts => twoSurfaces(facts, blocked))
  if (runs.some(surfaces => !surfaces)) return
  const [first, second] = runs[0]
  for (const check of first.checks) {
    const { label } = check.subject
    const variant = table.variants[0], start = label.indexOf(variant)
    if (start < 0 || label.indexOf(variant, start + 1) >= 0) continue
    const prefix = label.slice(0, start), suffix = label.slice(start + variant.length)
    const cases = runs.map((surfaces, index) => {
      const variant = table.variants[index], selector = prefix + variant + suffix
      const checks = surfaces.map(({ visit, checks }, index) =>
        visit.leaf === [first, second][index].visit.leaf &&
        checks.find(item => item.subject.label === selector && !graph.selectors.has(selector)))
      return checks.every(Boolean) && { variant, assertions: checks.map(assertionRef) }
    })
    if (!cases.every(Boolean)) continue
    const [tag, ambiguous] = graph.renderedTemplates(prefix, suffix)
    const render = tag && !ambiguous && renderContexts(tag, graph)
    if (render) return {
      assertion: cases[0].assertions[0], render: ref(tag), ...render,
      caseInput: table.key, variants: table.variants, cases: ref(table.items),
      visits: [first, second].map(({ visit }) => ref(visit.call)), variantAssertions: cases,
    }
  }
}
