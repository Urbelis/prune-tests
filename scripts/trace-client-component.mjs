import ts from 'typescript'
import { reactStateBindings } from './trace-client-field.mjs'
import { widgetTraces } from './trace-client-widget.mjs'
import { traceClassForm } from './trace-client-form.mjs'
import { traceSubmitGuard } from './trace-client-submit.mjs'
import { clientRenderValue, traceClientHandler } from './trace-client-handler.mjs'

import { identifier, tag, line, normalize, jsxTag, literal, walk, unwrap, attr, textAttr, attributeNames, element, unknown, enclosingFunction, selectorInfo, matches } from './trace-client-jsx.mjs'

// Follow the JSX tree back to the component's single return. Unknown conditions, wrappers,
// and spread attributes can hide the element or replace its public behavior.
function present(node, root, read = literal) {
  let child = element(node)
  while (true) {
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      const opening = ts.isJsxElement(child) ? child.openingElement : child
      if (!/^[a-z]/.test(tag(opening)) || attributeNames(opening).some(name =>
        !name || ['hidden', 'style', 'dangerouslySetInnerHTML'].includes(name))) return unknown
    }
    if (child === root) return true
    const parent = child.parent
    if (!parent) return unknown
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && child === parent.right) {
      const condition = read(parent.left)
      if (condition === undefined) return unknown
      if (!condition) return false
    } else if (ts.isConditionalExpression(parent) && child !== parent.condition) {
      const condition = read(parent.condition)
      if (condition === undefined) return unknown
      if (Boolean(condition) !== (child === parent.whenTrue)) return false
    } else if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent) && !ts.isJsxExpression(parent) &&
               !ts.isParenthesizedExpression(parent)) return unknown
    child = parent
  }
}

export function plainFieldUpdate(handler, state, owner) {
  if (handler && ts.isIdentifier(handler)) {
    const name = handler.text
    handler = owner.body.statements.find(stmt => ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) ??
      owner.body.statements.flatMap(stmt => ts.isVariableStatement(stmt) ? [...stmt.declarationList.declarations] : [])
        .find(decl => decl.name.text === name)?.initializer
  }
  if (!handler || !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler) || ts.isFunctionDeclaration(handler)) ||
      handler.parameters.length !== 1 || !ts.isIdentifier(handler.parameters[0].name)) return false
  let body = handler.body
  if (body && ts.isBlock(body)) {
    const statement = body.statements[0]
    if (body.statements.length !== 1 || !(ts.isExpressionStatement(statement) || ts.isReturnStatement(statement))) return false
    body = statement.expression
  }
  if (!body || !ts.isCallExpression(body) || identifier(body.expression) !== state.setter || body.arguments.length !== 1) return false
  const value = body.arguments[0]
  return ts.isPropertyAccessExpression(value) && value.name.text === 'value' &&
    ts.isPropertyAccessExpression(value.expression) && ['target', 'currentTarget'].includes(value.expression.name.text) &&
    identifier(value.expression.expression) === handler.parameters[0].name.text
}

function allowedEvents(control, root, event, field, owner) {
  if (event === 'onClick' && attributeNames(control).includes('form')) return false
  for (let node = control; node; node = node.parent) {
    const opening = ts.isJsxElement(node) ? node.openingElement : (jsxTag(node) ? node : undefined)
    if (opening) {
      const names = attributeNames(opening)
      if (names.some(name => !name)) return false
      for (const name of names.filter(name => /^on[A-Z]/.test(name))) {
        if (opening === control && name === event) continue
        if (opening === control && name === 'onChange' && field && plainFieldUpdate(attr(control, name), field, owner)) continue
        return false
      }
      if (tag(opening) === 'form' && event === 'onClick' && textAttr(control, 'type') !== 'button') return false
    }
    if (node === root) break
  }
  return true
}

export function observedOutput(tags, root, observation, read) {
  const matchesOutput = []
  for (const node of tags) {
    if (present(node, root, read) !== true) continue
    const info = selectorInfo(node, tags, read)
    if (matches(info, observation)) matchesOutput.push({node, text: info.text})
  }
  // Playwright's text locator selects the smallest element containing the expected text.
  const selected = observation.kind === 'getByText'
    ? matchesOutput.filter(({node}) => !matchesOutput.some(({node: child}) => child !== node &&
        child.pos > element(node).pos && child.end < element(node).end))
    : matchesOutput
  if (selected.length > 1) return unknown
  if (!selected.length) return
  const [{node, text}] = selected
  if (observation.matcher === 'toBeVisible') return node
  if (observation.matcher === 'toHaveText') {
    if (text === undefined) return unknown
    if (text === normalize(observation.value)) return node
  }
  if (observation.matcher === 'toHaveAttribute' && /^aria-[a-z]+$/.test(observation.attribute)) {
    const expression = attr(node, observation.attribute)
    if (!expression) return
    const value = read(expression)
    if (value === undefined) return unknown
    if (value !== null && String(value) === observation.value) return node
  }
}

function components(source) {
  const groups = new Map()
  walk(source, node => {
    if (!jsxTag(node) || !/^[a-z]/.test(tag(node))) return
    const owner = enclosingFunction(node)
    if (!owner) return
    if (!groups.has(owner)) groups.set(owner, [])
    groups.get(owner).push(node)
  })
  return groups
}

function possiblePage(path, route) {
  const page = /(?:^|\/)app\/((?:[\w-]+\/)*)page\.[jt]sx?$/.exec(path)
  if (!page || !route?.startsWith('/')) return true
  const expected = '/' + page[1].replace(/\/$/, '')
  const actual = route.split(/[?#]/, 1)[0].replace(/\/$/, '') || '/'
  return expected === actual
}

/**
 * @typedef {({kind: 'getByRole', role: string, label?: string} |
 *   {kind: 'getByLabel'|'getByTestId'|'getByText'|'locator', label: string}) & {exact?: true}} Selector
 * @typedef {Selector & ({matcher: 'toBeVisible' | 'toBeEditable'} | {matcher: 'toHaveText', value: string} |
 *   {matcher: 'toHaveAttribute', attribute: string, value: string})} Observation
 * @typedef {{control: Selector, observation: Observation, route?: string, pageHeading?: Selector, fields?: import('./scan-e2e.mjs').FilledField[]} &
 *   ({action: 'click'|'inspect'} | {action: 'fill'|'blur', value: string})} Interaction
 * @typedef {{path: string, controlLine: number, handlerLine?: number, handlerPath?: string, setterLine?: number, setterPath?: string,
 *   rulePath: string, ruleLine: number, renderLine: number, renderPath?: string, requirements?: string[]}} ComponentTrace
 */

/**
 * Index selectors once and trace each browser interaction in the uniquely matched component.
 * @param {Iterable<string>} componentPaths
 * @param {(path: string) => ts.SourceFile | undefined} getSource
 * @param {(specifier: string, importer: string) => string | undefined} resolve
 * @param {((text: string, sourcePath: string) => {key: string, path: string, importer?: string} | undefined)} [findMessageId]
 * @param {ReturnType<typeof import('./scan-component-import.mjs').partialComponentImports>} [partialImport]
 * @returns {(interaction: Interaction) => ComponentTrace | undefined}
 */
export function createComponentTrace(componentPaths, getSource, resolve, findMessageId, partialImport) {
  const inferred = new Set()
  const resolveImport = (source, specifier) => {
    const path = resolve(specifier, source.fileName)
    if (path) return getSource(path)
    const local = partialImport?.(specifier, source.fileName)
    if (local?.kind !== 'inferred') return
    const target = getSource(local.path)
    if (target) inferred.add(`Confirm that ${specifier} resolves to ${local.path}.`)
    return target
  }
  resolveImport.missing = (source, specifier) => !resolve(specifier, source.fileName) &&
    partialImport?.(specifier, source.fileName)?.kind === 'missing'
  function record(trace) {
    if (trace && inferred.size) trace.requirements = [...new Set([...(trace.requirements ?? []), ...inferred])]
    return trace
  }
  const resolveKnown = (source, specifier) => {
    const path = resolve(specifier, source.fileName)
    return path ? getSource(path) : undefined
  }
  const reader = (source, state, value) => expression => {
    const constant = literal(expression)
    return constant !== undefined ? constant : clientRenderValue({source, expression, state, value, resolveImport: resolveKnown})?.value
  }
  const paths = [...componentPaths], controls = []
  // Only screen-runner interactions need the additional React source index.
  let screenSources
  function screenIndex() {
    return screenSources ??= paths.flatMap(path => {
      const source = getSource(path)
      if (!source) return []
      const widgets = []
      for (const [owner, tags] of components(source)) {
        if (!owner.body || !ts.isBlock(owner.body) || !tags.some(n => tag(n) === 'button')) continue
        const states = reactStateBindings(owner, source)
        if (states.some(s => typeof s.initial === 'boolean')) widgets.push({owner, tags, states})
      }
      return [{path, source, widgets}]
    })
  }
  for (const path of paths) {
    const source = getSource(path)
    if (!source) continue
    for (const tags of components(source).values())
      for (const node of tags)
        if (['button', 'textarea', 'input'].includes(tag(node)))
          controls.push({path, pos: node.pos, controlLine: line(source, node), ...selectorInfo(node, tags, reader(source))})
  }
  return function trace(interaction) {
    const {action, control, observation} = interaction
    const candidates = controls.filter(info =>
      (action === 'click' ? info.tag === 'button' : info.tag !== 'button') &&
      matches(info, control) && possiblePage(info.path, interaction.route))
    if (interaction.fields && (action === 'click' || action === 'inspect')) {
      const positions = new Map()
      for (const {path, source, widgets} of screenIndex()) {
        if (!possiblePage(path, interaction.route)) continue
        const hits = []
        for (const traceForm of [traceClassForm, traceSubmitGuard]) {
          inferred.clear()
          const form = record(traceForm(source, interaction, resolveImport, findMessageId))
          if (form) hits.push({path: form.path, controlLine: form.controlLine, trace: form})
        }
        for (const {owner, tags, states} of widgets) {
          inferred.clear()
          for (const hit of widgetTraces(source, owner, tags, states, interaction, resolveImport)) {
            record(hit.trace)
            hits.push(hit)
          }
        }
        for (const hit of hits) {
          const key = hit.path + ':' + hit.controlLine
          if (positions.has(key) && hit.pos !== undefined && positions.get(key).pos !== hit.pos) return
          if (!positions.has(key) || hit.trace) positions.set(key, hit)
        }
      }
      if (positions.size) {
        if (positions.size !== 1 || candidates.length > 1 || candidates.some(c => !positions.has(c.path + ':' + c.controlLine))) return
        const hit = [...positions.values()][0]
        if (hit.trace) return hit.trace
      }
      if (action === 'inspect') return
    }
    if (candidates.length !== 1) return
    const [{path, pos}] = candidates
    const source = getSource(path)
    if (!source) return
    const group = [...components(source)].find(([, tags]) => tags.some(node => node.pos === pos))
    if (!group) return
    const [owner, tags] = group
    const node = tags.find(tag => tag.pos === pos)
    if (!owner.body || !ts.isBlock(owner.body)) return
    const statements = owner.body.statements
    const render = statements.at(-1)
    if (!render || !ts.isReturnStatement(render) || statements.slice(0, -1).some(stmt =>
      !ts.isVariableStatement(stmt) && !ts.isFunctionDeclaration(stmt) && !ts.isExpressionStatement(stmt))) return
    const root = unwrap(render.expression)
    if (!root || present(node, root) !== true) return
    const states = reactStateBindings(owner, source)
    const otherSetters = new Map(states.map(state => [state.setter, state.name]))
    const valueProp = attr(node, 'value')
    const field = states.find(state => valueProp && ts.isIdentifier(valueProp) && valueProp.text === state.name)
    const names = attributeNames(node)
    if (names.includes('disabled') || names.includes('readOnly') || textAttr(node, 'type') === 'hidden') return
    if (action === 'blur' && valueProp && (!field || !plainFieldUpdate(attr(node, 'onChange'), field, owner))) return
    const event = action === 'blur' ? 'onBlur' : action === 'click' ? 'onClick' :
      names.includes('onChange') ? 'onChange' : 'onInput'
    const handler = attr(node, event)
    if (!handler || !allowedEvents(node, root, event, field, owner)) return
    for (const state of states) {
      const proof = traceClientHandler({
        source, handler, setter: state.setter, field: field?.name, event,
        inputValue: 'value' in interaction ? interaction.value : undefined, otherSetters, initialValue: state.initial, resolveImport: resolveKnown,
      })
      if (!proof || proof.value === undefined || proof.value === state.initial) continue
      const calls = new Set(proof.setterCalls.map(call => call.expression))
      let alternativeWriter = false
      walk(owner.body, child => {
        if (ts.isIdentifier(child) && child.text === state.setter && child !== state.binding && !calls.has(child))
          alternativeWriter = true
      })
      if (alternativeWriter) continue
      const before = reader(source, state.name, state.initial)
      const output = observedOutput(tags, root, observation, reader(source, state.name, proof.value))
      if (output && output !== unknown && present(output, root, before) !== unknown &&
          !observedOutput(tags, root, observation, before)) return {
        path, controlLine: line(source, node), handlerLine: proof.handlerLine,
        ...(proof.handlerPath !== path && {handlerPath: proof.handlerPath}),
        ...(proof.setterPath !== path && {setterPath: proof.setterPath}),
        setterLine: proof.setterLine, rulePath: proof.rulePath, ruleLine: proof.ruleLine,
        renderLine: line(source, output),
      }
    }
  }
}
