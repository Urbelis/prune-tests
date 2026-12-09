import ts from 'typescript'
import { clientRenderValue, traceClientHandler } from './trace-client-handler.mjs'

const identifier = node => node && ts.isIdentifier(node) ? node.text : undefined
const tag = node => node.tagName.getText()
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
const normalize = text => typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : undefined
const jsxTag = node => ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)
const literal = node => {
  if (node && ts.isStringLiteralLike(node)) return node.text
  if (node && ts.isNumericLiteral(node)) return Number(node.text)
  if (node?.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node?.kind === ts.SyntaxKind.FalseKeyword) return false
  if (node?.kind === ts.SyntaxKind.NullKeyword) return null
}

function walk(node, visit) {
  visit(node)
  ts.forEachChild(node, child => { walk(child, visit) })
}

function unwrap(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))) node = node.expression
  return node
}

function attr(node, name) {
  const item = node.attributes.properties.find(prop => ts.isJsxAttribute(prop) && identifier(prop.name) === name)
  const value = item?.initializer
  return value && ts.isJsxExpression(value) ? unwrap(value.expression) : value
}

const textAttr = (node, name, read = literal) => {
  const expression = attr(node, name)
  const result = expression && read(expression)
  return typeof result === 'string' ? result : undefined
}
const attributeNames = node => node.attributes.properties.map(prop => prop.name?.text)
const element = node => ts.isJsxOpeningElement(node) ? node.parent : node
const unknown = Symbol('unknown')

function contents(node, read = literal) {
  const parts = []
  for (const child of node.children ?? []) {
    if (ts.isJsxText(child)) parts.push(child.text)
    else if (ts.isJsxExpression(child)) {
      if (!child.expression) continue
      const result = read(child.expression)
      if (result === undefined) return
      parts.push(typeof result === 'string' || typeof result === 'number' ? String(result) : '')
    } else if (ts.isJsxElement(child) && /^[a-z]/.test(tag(child.openingElement))) {
      const result = contents(child, read)
      if (result === undefined) return
      parts.push(result)
    } else return
  }
  return normalize(parts.join(''))
}

function enclosingFunction(node) {
  while (node && !ts.isFunctionLike(node)) node = node.parent
  return node
}

function labelText(node, tags, read) {
  const labelledBy = textAttr(node, 'aria-labelledby', read)
  if (typeof labelledBy === 'string') {
    const labels = labelledBy.trim().split(/\s+/).map(id => {
      const targets = tags.filter(tag => textAttr(tag, 'id') === id)
      return targets.length === 1 ? contents(element(targets[0]), read) : undefined
    })
    if (labels.every(label => label !== undefined)) return normalize(labels.join(' '))
    return
  }
  const label = textAttr(node, 'aria-label', read)
  if (label !== undefined) return normalize(label)
  const id = textAttr(node, 'id')
  for (const candidate of tags) {
    if (tag(candidate) !== 'label' || !ts.isJsxOpeningElement(candidate)) continue
    const parent = candidate.parent
    if (id && textAttr(candidate, 'htmlFor') === id) return contents(parent, read)
    if (node.pos > parent.pos && node.end < parent.end) {
      // Only a label with one field and plain text can identify a wrapped control.
      if (parent.children.filter(child => ts.isJsxSelfClosingElement(child)).length !== 1) return
      const words = parent.children.filter(ts.isJsxText).map(child => child.text)
      if (words.length) return normalize(words.join(' '))
    }
  }
}

function role(node) {
  const explicit = textAttr(node, 'role')
  if (explicit) return explicit
  const name = tag(node)
  if (name === 'button' || name === 'dialog') return name
  if (name === 'textarea' || (name === 'input' && [undefined, 'text', 'tel', 'url', 'email'].includes(textAttr(node, 'type'))))
    return 'textbox'
}

function selectorInfo(node, tags, read) {
  const label = labelText(node, tags, read)
  const text = contents(element(node), read)
  return {
    tag: tag(node), role: role(node), label, name: label ?? (tag(node) === 'button' ? text : undefined),
    text, id: textAttr(node, 'id'), nameAttr: textAttr(node, 'name'),
    testId: textAttr(node, 'data-testid'), ariaLabel: textAttr(node, 'aria-label'),
  }
}

function matches(info, target) {
  const name = normalize(target.label)
  const textMatches = text => typeof text === 'string' && name !== undefined &&
    (target.exact ? text === name : text.toLowerCase().includes(name.toLowerCase()))
  if (target.kind === 'getByLabel') return textMatches(info.label)
  if (target.kind === 'getByTestId') return info.testId === target.label
  if (target.kind === 'getByText') return textMatches(info.text)
  if (target.kind === 'locator') {
    if (name === undefined) return false
    if (/^#[\w-]+$/.test(name)) return info.id === name.slice(1)
    const css = /^(input|textarea|button)?\[(name|id|data-testid|aria-label)=["']([^"'\]]+)["']\]$/.exec(name)
    if (!css || (css[1] && css[1] !== info.tag)) return false
    return info[{name:'nameAttr', id:'id', 'data-testid':'testId', 'aria-label':'ariaLabel'}[css[2]]] === css[3]
  }
  return info.role === (target.role ?? target.kind) && (name === undefined || textMatches(info.name))
}

function reactStateBindings(owner, source) {
  const hooks = new Set(), namespaces = new Set()
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== 'react' || stmt.importClause?.isTypeOnly) continue
    const clause = stmt.importClause
    if (clause?.name) namespaces.add(clause.name.text)
    const bindings = clause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text)
    if (bindings && ts.isNamedImports(bindings))
      for (const item of bindings.elements)
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === 'useState') hooks.add(item.name.text)
  }
  const states = []
  for (const stmt of owner.body.statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const decl of stmt.declarationList.declarations) {
      const init = decl.initializer
      if (!init || !ts.isCallExpression(init) || !ts.isArrayBindingPattern(decl.name)) continue
      const fn = init.expression
      const isHook = ts.isIdentifier(fn) ? hooks.has(fn.text) :
        ts.isPropertyAccessExpression(fn) && namespaces.has(identifier(fn.expression)) && fn.name.text === 'useState'
      const [state, setter] = decl.name.elements
      if (!isHook || decl.name.elements.length !== 2 || !ts.isBindingElement(state) || !ts.isBindingElement(setter) ||
          !ts.isIdentifier(state.name) || !ts.isIdentifier(setter.name) || init.arguments.length !== 1) continue
      const initial = literal(init.arguments[0])
      if (initial !== undefined) states.push({name: state.name.text, setter: setter.name.text, binding: setter.name, initial})
    }
  }
  return states
}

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

function plainFieldUpdate(handler, state, owner) {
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

function observedOutput(tags, root, observation, read) {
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
 * @typedef {Selector & ({matcher: 'toBeVisible'} | {matcher: 'toHaveText', value: string} |
 *   {matcher: 'toHaveAttribute', attribute: string, value: string})} Observation
 * @typedef {{control: Selector, observation: Observation, route?: string} &
 *   ({action: 'click'} | {action: 'fill'|'blur', value: string})} Interaction
 * @typedef {{path: string, controlLine: number, handlerLine: number, handlerPath?: string, setterLine: number, setterPath?: string,
 *   rulePath: string, ruleLine: number, renderLine: number}} ComponentTrace
 */

/**
 * Index selectors once and trace each browser interaction in the uniquely matched component.
 * @param {Iterable<string>} componentPaths
 * @param {(path: string) => ts.SourceFile | undefined} getSource
 * @param {(specifier: string, importer: string) => string | undefined} resolve
 * @returns {(interaction: Interaction) => ComponentTrace | undefined}
 */
export function createComponentTrace(componentPaths, getSource, resolve) {
  const resolveImport = (source, specifier) => {
    const path = resolve(specifier, source.fileName)
    return path ? getSource(path) : undefined
  }
  const reader = (source, state, value) => expression => {
    const constant = literal(expression)
    return constant !== undefined ? constant : clientRenderValue({source, expression, state, value, resolveImport})?.value
  }
  const controls = []
  for (const path of componentPaths) {
    const source = getSource(path)
    if (!source) continue
    for (const tags of components(source).values())
      for (const node of tags)
        if (['button', 'textarea', 'input'].includes(tag(node)))
          controls.push({path, pos: node.pos, ...selectorInfo(node, tags, reader(source))})
  }
  return function trace(interaction) {
    const {action, control, observation} = interaction
    const candidates = controls.filter(info =>
      (action === 'click' ? info.tag === 'button' : info.tag !== 'button') &&
      matches(info, control) && possiblePage(info.path, interaction.route))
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
        inputValue: action === 'click' ? undefined : interaction.value, otherSetters, initialValue: state.initial, resolveImport,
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
