import ts from 'typescript'
import { attr, attributeNames, element, identifier, jsxTag, line, literal, matches, normalize, tag, unknown, unwrap, walk } from './trace-client-jsx.mjs'
import { attributes, missingImport, nativeField, propBindings, reactStateBindings, readFieldValue, wrappedComponent } from './trace-client-field.mjs'

/** @param {ts.Node | undefined} n @returns {n is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration} */
const fn = n => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n))
const returned = f => !f?.body ? undefined : !ts.isBlock(f.body) ? unwrap(f.body) :
  ts.isReturnStatement(f.body.statements.at(-1) ?? f.body) ? unwrap(f.body.statements.at(-1).expression) : undefined
const opening = n => n && (ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : undefined)
const prop = (object, key) => object?.properties?.find(p => ts.isPropertyAssignment(p) && identifier(p.name) === key)?.initializer
const declarations = f => [...(f?.body?.statements ?? [])].flatMap(s => ts.isVariableStatement(s) ? [...s.declarationList.declarations] : [])
const local = (f, name) => name ? declarations(f).find(d => identifier(d.name) === name)?.initializer : undefined
const enclosing = n => ts.findAncestor(n.parent, fn)
const at = n => line(n.getSourceFile(), n)
const handlerToken = Symbol('clicked handler')
const outputToken = Symbol('rendered validation message')

function descendants(n, pred) {
  const found = []
  walk(n, child => { if (pred(child)) found.push(child) })
  return found
}

// Follow DOM children of a returned JSX tree. Do not follow JSX in props, event handlers,
// or uncalled local helpers. A conditional form describes an explicit fixture prerequisite.
function inRender(node, owner, conditions, depth = 0) {
  if (depth > 2) return false
  const component = enclosing(node), root = returned(component)
  if (!root || !component?.body) return false
  if (ts.isBlock(component.body) && component.body.statements.slice(0, -1).some(st =>
    ts.isReturnStatement(st) || (ts.isIfStatement(st) && literal(st.expression) === true &&
    descendants(st.thenStatement, ts.isReturnStatement).length))) return false
  let child = node
  if (jsxTag(child)) child = element(child)
  while (child !== root) {
    const parent = child.parent
    if (!parent) return false
    if (ts.isJsxElement(parent)) {
      if (!/^[a-z]/.test(tag(parent.openingElement)) ||
          attributeNames(parent.openingElement).some(n => !n || ['hidden','inert','style','dangerouslySetInnerHTML','onClickCapture','onSubmitCapture'].includes(n))) return false
    } else if (ts.isBinaryExpression(parent) && parent.right === child && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      if (literal(parent.left) === false) return false
      conditions.add(parent.left.getText())
    } else if (!ts.isJsxExpression(parent) && !ts.isJsxFragment(parent) && !ts.isParenthesizedExpression(parent)) return false
    child = parent
  }
  if (component === owner) return true
  const name = ts.isVariableDeclaration(component.parent) && identifier(component.parent.name), outer = returned(owner)
  if (!name || !outer || enclosing(component) !== owner) return false
  const calls = descendants(outer, n => ts.isCallExpression(n) && !n.arguments.length && identifier(n.expression) === name)
  return calls.length === 1 && inRender(calls[0], owner, conditions, depth + 1)
}

// Read a local formatter built from literal pieces. Configuration flags are inputs to the
// proposed component test. Source code is never executed.
function formatted(node, owner, env, resolve, budget = {steps: 240}) {
  const n = unwrap(node)
  if (!n || --budget.steps < 0) return unknown
  const read = (part, scope = env) => formatted(part, owner, scope, resolve, budget)
  if (ts.isArrayLiteralExpression(n) && !n.elements.length) return []
  if (ts.isIdentifier(n) && env.has(n.text)) return env.get(n.text)
  if (ts.isTemplateExpression(n)) {
    let value = n.head.text
    for (const span of n.templateSpans) {
      const part = read(span.expression)
      if (!['string','number'].includes(typeof part)) return unknown
      value += part + span.literal.text
    }
    return value
  }
  if (ts.isPropertyAccessExpression(n) && n.name.text === 'length') {
    const list = read(n.expression)
    if (Array.isArray(list)) return list.length
  }
  if (ts.isElementAccessExpression(n)) {
    const list = read(n.expression), index = read(n.argumentExpression)
    if (Array.isArray(list) && Number.isInteger(index)) return list[index]
  }
  if (ts.isBinaryExpression(n)) {
    const l = read(n.left), r = read(n.right)
    if (l === unknown || r === unknown) return unknown
    if (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return l ?? r
    if (typeof l === 'number' && typeof r === 'number') {
      if (n.operatorToken.kind === ts.SyntaxKind.GreaterThanToken) return l > r
      if (n.operatorToken.kind === ts.SyntaxKind.MinusToken) return l - r
    }
  }
  if (ts.isCallExpression(n)) {
    if (ts.isPropertyAccessExpression(n.expression)) {
      const list = read(n.expression.expression), args = n.arguments.map(arg => read(arg))
      if (Array.isArray(list) && list.length <= 8 && args.every(a => a !== unknown)) {
        if (n.expression.name.text === 'slice' && args.length === 2 && args.every(Number.isInteger)) return list.slice(...args)
        if (n.expression.name.text === 'join' && args.length === 1 && typeof args[0] === 'string') return list.join(args[0])
      }
    }
    const f = local(owner, identifier(n.expression))
    if (fn(f) && f.body && ts.isBlock(f.body) && !n.arguments.length && !f.parameters.length && f.body.statements.length <= 12) {
      const scope = new Map(env)
      const run = statements => {
        for (const stmt of statements) {
          if (--budget.steps < 0) return {value: unknown}
          if (ts.isReturnStatement(stmt)) return {value: read(stmt.expression, scope)}
          if (ts.isVariableStatement(stmt)) {
            for (const d of stmt.declarationList.declarations) {
              if (!ts.isIdentifier(d.name)) return {value: unknown}
              scope.set(d.name.text, read(d.initializer, scope))
            }
          } else if (ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isBlock(stmt.thenStatement)) {
            const cond = read(stmt.expression, scope)
            if (cond === unknown) return {value: unknown}
            if (cond) { const result = run(stmt.thenStatement.statements); if (result) return result }
          } else {
            const call = ts.isExpressionStatement(stmt) && stmt.expression
            if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) ||
                call.expression.name.text !== 'push' || call.arguments.length !== 1) return {value: unknown}
            const list = scope.get(identifier(call.expression.expression)), value = read(call.arguments[0], scope)
            if (!Array.isArray(list) || list.length >= 8 || typeof value !== 'string') return {value: unknown}
            list.push(value)
          }
        }
      }
      return run(f.body.statements)?.value ?? unknown
    }
  }
  return readFieldValue(n, env, resolve)
}

// Trace an event or message prop through the returned markup of imported function
// components. Unknown branches cannot supply a visible node. Ignore callbacks in props.
function markup(root, env, resolve) {
  const buttons = [], outputs = []
  let steps = 600
  function visit(raw, scope, button, depth) {
    const n = unwrap(raw)
    if (!n || --steps < 0 || depth > 12) return
    const read = expr => readFieldValue(expr, scope, resolve)
    if (ts.isJsxText(n)) { if (button) button.parts.push(n.text); return }
    if (ts.isJsxExpression(n)) return visit(n.expression, scope, button, depth + 1)
    if (ts.isConditionalExpression(n)) {
      const condition = read(n.condition)
      if (condition !== unknown) return visit(condition ? n.whenTrue : n.whenFalse, scope, button, depth + 1)
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      const condition = read(n.left)
      if (condition !== unknown && condition) return visit(n.right, scope, button, depth + 1)
      if (condition !== unknown) return
    } else if (ts.isJsxFragment(n)) {
      for (const child of n.children) visit(child, scope, button, depth + 1)
      return
    } else if (opening(n)) {
      const op = opening(n), props = attributes(op, read)
      if (!props) return
      if (props.hidden || props.inert || props.style || props.dangerouslySetInnerHTML || [true, 'true', unknown].includes(props['aria-hidden'])) return
      if (/^[A-Z]/.test(tag(op))) {
        const f = wrappedComponent(op, resolve), body = returned(f)
        if (!body) {
          if (button) button.opaque = true
          const specifier = missingImport(op.tagName, resolve)
          if (!specifier || !attr(op, 'onClick') || props.saving || props.loading || (props.role !== undefined && props.role !== 'button')) return
          const names = ['aria-label', 'label', 'defaultMessage'].filter(key => key in props)
          const named = names.length === 1 && typeof props[names[0]] === 'string' && !props['aria-labelledby']
          buttons.push({node: op, props, parts: named ? [props[names[0]]] : [], specifier, nameProp: named ? names[0] : undefined})
          return
        }
        const values = propBindings(f, {...props, children: {nodes: n.children ?? [], scope}})
        if (values) return visit(body, values, button, depth + 1)
      } else {
        if (tag(op) === 'button') { button = {node: op, props, parts: []}; buttons.push(button) }
        for (const child of n.children ?? []) visit(child, scope, button, depth + 1)
        return
      }
    } else {
      const value = read(n)
      if (value === outputToken) { outputs.push(n); return }
      if (value?.nodes && value.scope instanceof Map) {
        for (const child of value.nodes) visit(child, value.scope, button, depth + 1)
        return
      }
      if (typeof value === 'string') { if (button) button.parts.push(value); return }
      if (value === null || value === undefined || value === false) return
    }
    if (button) button.opaque = true
  }
  visit(root, env, undefined, 0)
  return {buttons, outputs}
}


function guardField(condition, handler, fields) {
  if (!ts.isPrefixUnaryExpression(condition) || condition.operator !== ts.SyntaxKind.ExclamationToken) return
  const name = identifier(condition.operand)
  if (!name) return
  const decl = declarations(handler).find(d => identifier(d.name) === name)
  const state = decl ? identifier(decl.initializer) : name
  const bound = fields.filter(f => identifier(attr(f, 'value')) === state)
  if (bound.length !== 1) return
  const field = bound[0], ref = identifier(attr(field, 'ref'))
  let readsRef = false
  // A local alias can synchronize from this field's own DOM ref and normalize its text.
  for (const id of descendants(handler.body, n => identifier(n) === name && n.pos < condition.pos)) {
    const parent = id.parent
    if (!ts.isBinaryExpression(parent) || parent.left !== id ||
        parent.operatorToken.kind < ts.SyntaxKind.FirstAssignment || parent.operatorToken.kind > ts.SyntaxKind.LastAssignment) continue
    let expr = parent.right
    while (ts.isCallExpression(expr) && !expr.arguments.length && ts.isPropertyAccessExpression(expr.expression) &&
        ['trim','toLowerCase'].includes(expr.expression.name.text)) expr = expr.expression.expression
    if (identifier(expr) === name) continue
    if (!decl || !ref || !ts.isPropertyAccessExpression(expr) || expr.name.text !== 'value' ||
        !ts.isPropertyAccessExpression(expr.expression) || expr.expression.name.text !== 'current' ||
        identifier(expr.expression.expression) !== ref) return
    readsRef = true
  }
  return {field, state, readsRef}
}

function flagsFor(branch, fields, owner) {
  const flags = new Set()
  for (const f of [branch, ...fields.flatMap(field => {
    const p = attr(field, 'placeholder')
    return p && ts.isCallExpression(p) ? [local(owner, identifier(p.expression))].filter(fn) : []
  })]) {
    for (const st of descendants(f, ts.isIfStatement)) {
      const flag = identifier(st.expression)
      if (flag && local(owner, flag)) flags.add(flag)
    }
  }
  return [...flags]
}

function messageFor(expr, branch, expected, scope, resolve, findMessageId) {
  if (literal(expr) === expected) return {}
  if (!ts.isCallExpression(expr)) return
  // Only React Intl's formatMessage binding can map a descriptor to the supplied catalog.
  const formatter = readFieldValue(expr.expression, new Map(), resolve)
  if (typeof formatter !== 'symbol' || formatter === unknown) return
  const obj = expr.arguments[0]
  if (!obj || !ts.isObjectLiteralExpression(obj)) return
  const id = prop(obj, 'id')
  if (!id) return
  const fallback = literal(prop(obj, 'defaultMessage'))
  const hit = findMessageId?.(expected, expr.getSourceFile().fileName)
  if (fallback === expected && (!hit?.importer || literal(id) === hit.key)) return hit?.importer ? {catalog: hit} : {}
  if (!hit || (fallback !== undefined && fallback !== expected)) return
  const variable = identifier(id), statements = branch.statements
  let key = literal(id)
  if (variable) {
    for (const st of statements) {
      if (st.end >= expr.end) break
      if (ts.isVariableStatement(st)) {
        const d = st.declarationList.declarations.find(d => identifier(d.name) === variable)
        if (d) key = literal(d.initializer)
      } else if (descendants(st, n => identifier(n) === variable).length) {
        if (!ts.isIfStatement(st) || st.elseStatement || !ts.isBlock(st.thenStatement) ||
            st.thenStatement.statements.length !== 1 || typeof key !== 'string') return
        const write = st.thenStatement.statements[0]
        if (!ts.isExpressionStatement(write) || !ts.isBinaryExpression(write.expression) ||
            write.expression.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken ||
            identifier(write.expression.left) !== variable || typeof literal(write.expression.right) !== 'string') return
        const active = scope.get(identifier(st.expression))
        if (typeof active !== 'boolean') return
        if (active) key += literal(write.expression.right)
      }
    }
  }
  return key === hit.key ? {catalog: hit} : undefined
}

function linkedForm(form, click, handlers) {
  const h = attr(click, 'onClick')
  const handler = identifier(h)
  const submit = attr(form, 'onSubmit')
  if (!handler || !handlers.has(handler)) return
  if (submit && identifier(submit) !== handler) {
    if (!fn(submit) || !submit.body || !ts.isBlock(submit.body) || submit.body.statements.length !== 1) return
    const st = submit.body.statements[0]
    if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression) || identifier(st.expression.expression) !== handler) return
  }
  return handler
}

// Confirm that the filled native input receives the component's value, forwards its
// ref, and delivers its change event to the setter for that same value.
function acceptsFill(field, native, owner, state, resolve) {
  if (!native?.enabledForInput) return false
  const wrapper = wrappedComponent(field, resolve), param = wrapper?.parameters[0]?.name
  if (!wrapper?.body || !param || !ts.isObjectBindingPattern(param)) return false
  const ref = identifier(wrapper.parameters[1]?.name)
  const tags = descendants(wrapper.body, n => jsxTag(n) && at(n) === native.line && tag(n) === 'input')
  if (tags.length !== 1 || !ref || identifier(attr(tags[0], 'ref')) !== ref) return false
  const paramName = key => identifier(param.elements.find(e => identifier(e.propertyName ?? e.name) === key)?.name)
  if (identifier(attr(tags[0], 'value')) !== paramName('value')) return false
  const change = local(wrapper, identifier(attr(tags[0], 'onChange')))
  if (!fn(change) || !change.body || !ts.isBlock(change.body)) return false
  const event = identifier(change.parameters[0]?.name)
  const caller = paramName('onChange'), dispatch = change.body.statements.at(-1)
  if (!caller || !event || !dispatch || !ts.isIfStatement(dispatch) || dispatch.elseStatement ||
      identifier(dispatch.expression) !== caller || !ts.isBlock(dispatch.thenStatement) ||
      dispatch.thenStatement.statements.length !== 1) return false
  const invocation = dispatch.thenStatement.statements[0]
  if (!ts.isExpressionStatement(invocation) || !ts.isCallExpression(invocation.expression) ||
      identifier(invocation.expression.expression) !== caller || invocation.expression.arguments.length !== 1 ||
      identifier(invocation.expression.arguments[0]) !== event) return false
  const setters = new Set(reactStateBindings(wrapper, wrapper.getSourceFile()).map(s => s.setter))
  if (change.body.statements.slice(0,-1).some(st => !ts.isExpressionStatement(st) ||
      !ts.isCallExpression(st.expression) || !ts.isIdentifier(st.expression.expression) || !setters.has(st.expression.expression.text) || st.expression.arguments.some(arg => literal(arg) === undefined))) return false

  const receiver = local(owner, identifier(attr(field, 'onChange')))
  if (!fn(receiver) || !receiver.body || !ts.isBlock(receiver.body)) return false
  const target = receiver.parameters[0]?.name
  if (!target || !ts.isObjectBindingPattern(target)) return false
  const targetBinding = target.elements.find(e => identifier(e.propertyName ?? e.name) === 'target')?.name
  if (!targetBinding || !ts.isObjectBindingPattern(targetBinding)) return false
  const value = identifier(targetBinding.elements.find(e => identifier(e.propertyName ?? e.name) === 'value')?.name)
  const set = receiver.body.statements[0]
  return !!value && !!set && ts.isExpressionStatement(set) && ts.isCallExpression(set.expression) &&
    identifier(set.expression.expression) === state.setter && set.expression.arguments.length === 1 &&
    identifier(set.expression.arguments[0]) === value &&
    descendants(receiver.body, n => ts.isCallExpression(n) && identifier(n.expression) === state.setter).length === 1
}

function guardTrace(source, form, owner, click, handlerName, i, resolve, findMessageId, conditions) {
  const handler = local(owner, handlerName)
  if (!fn(handler) || !handler.body || !ts.isBlock(handler.body) || handler.body.statements.length > 50) return
  const states = reactStateBindings(owner, source, true)
  /** @type {Map<string, unknown>} */
  const env = new Map(states.map(s => [s.name, s.initial]))
  env.set(handlerName, handlerToken)
  const root = element(form)
  const fields = descendants(root, n => jsxTag(n) && !!attr(n, 'value') && inRender(n, owner, new Set()))
  const controls = markup(element(form), env, resolve).buttons.filter(b => !b.opaque && !b.props.disabled &&
    (b.props.role === undefined || b.props.role === 'button') &&
    ![true, 'true', unknown].includes(b.props['aria-disabled']) &&
    (b.specifier && !b.nameProp || !b.props['aria-labelledby'] && matches({role: 'button', name: b.props['aria-label'] ?? normalize(b.parts.join(''))}, i.control)))
  if (controls.length !== 1) return
  const button = controls[0]
  if (button.props.onClick !== handlerToken || button.props.onClickCapture || button.specifier && !button.nameProp) return
  const statements = handler.body.statements
  const first = statements[0]
  if (!first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression) || first.expression.arguments.length ||
      !ts.isPropertyAccessExpression(first.expression.expression) || first.expression.expression.name.text !== 'preventDefault' ||
      identifier(first.expression.expression.expression) !== identifier(handler.parameters[0]?.name)) return
  const guards = statements.map((s, index) => {
    if (!ts.isIfStatement(s) || s.elseStatement || !ts.isBlock(s.thenStatement)) return
    const last = s.thenStatement.statements.at(-1), field = guardField(s.expression, handler, fields)
    if (!field || !last || !ts.isReturnStatement(last) || last.expression) return
    return {stmt: s, branch: s.thenStatement, ...field, index}
  }).filter(g => g !== undefined)
  const filled = i.fields ?? []
  if (filled.length > 5 || filled.some(f => !f.populated && (typeof f.value !== 'string' || !f.value.trim()))) return
  const renders = descendants(owner.body, n => jsxTag(n) && /^[A-Z]/.test(tag(n)) && inRender(n, owner, new Set()))
  for (const [j, guard] of guards.entries()) {
    const guardedState = states.find(s => s.name === guard.state)
    if (j !== filled.length || !guardedState || guardedState.initial !== undefined && guardedState.initial !== '') continue
    const branch = guard.branch
    // Stop if a preceding early exit or asynchronous result can decide this path.
    if (statements.slice(0, guard.index).some(s => !guards.slice(0,j).some(g => g.stmt === s) &&
        descendants(s, n => ts.isAwaitExpression(n) || ts.isReturnStatement(n) || ts.isThrowStatement(n)).length)) continue
    const success = statements.at(-1)
    if (!success || !ts.isExpressionStatement(success) || !ts.isCallExpression(success.expression) ||
        success.pos <= guard.stmt.pos || !fn(local(owner, identifier(success.expression.expression)))) continue
    const successName = identifier(success.expression.expression)
    const service = local(owner, successName)
    const calls = new Set([successName])
    for (const awaited of descendants(service, ts.isAwaitExpression)) {
      for (const call of descendants(awaited.expression, ts.isCallExpression)) calls.add(call.expression.getText())
    }
    const callsService = st => descendants(st, n => ts.isCallExpression(n) && calls.has(n.expression.getText())).length > 0
    if (statements.slice(0, guard.index).some(callsService) || branch.statements.some(callsService)) continue
    const flags = flagsFor(branch, fields, owner)
    if (flags.length > 4) continue
    for (let mask = 0; mask < 2 ** flags.length; mask++) {
      const config = Object.fromEntries(flags.map((f, index) => [f, !!(mask & (1 << index))]))
      if (flags.some(flag => {
        const fixed = readFieldValue(local(owner, flag), env, resolve)
        return typeof fixed === 'boolean' && fixed !== config[flag]
      })) continue
      const scope = new Map([...env, ...Object.entries(config)])
      const read = n => formatted(n, owner, scope, resolve)
      const nativeFields = []
      if (guard.readsRef) {
        const label = read(attr(guard.field, 'aria-label') ?? attr(guard.field, 'placeholder'))
        if (typeof label !== 'string') continue
        const native = nativeField(guard.field, source, {kind: 'getByRole', role: 'textbox', label}, resolve, read)
        const state = states.find(s => s.name === guard.state)
        if (!native || !state || !acceptsFill(guard.field, native, owner, state, resolve)) continue
        nativeFields.push(native)
      }
      const matched = guards.slice(0,j).map((prior, index) => {
        const found = fields.map(f => nativeField(f, source, filled[index].control, resolve, read))
        const state = states.find(s => s.name === prior.state)
        const native = found[fields.indexOf(prior.field)]
        if (!native || !state || found.filter(Boolean).length !== 1 || !acceptsFill(prior.field, native, owner, state, resolve)) return false
        nativeFields.push(native)
        return true
      })
      if (matched.some(v => !v)) continue
      for (const [writeIndex, st] of branch.statements.entries()) {
        const call = ts.isExpressionStatement(st) && st.expression
        if (!call || !ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isObjectLiteralExpression(call.arguments[0])) continue
        const outputState = states.find(s => s.setter === identifier(call.expression))
        if (!outputState || branch.statements.slice(0, writeIndex).some(earlier =>
            descendants(earlier, n => ts.isAwaitExpression(n) || ts.isThrowStatement(n) || ts.isReturnStatement(n) ||
              ts.isCallExpression(n) && [successName, outputState.setter].includes(identifier(n.expression))).length) ||
            branch.statements.slice(writeIndex + 1, -1).some(later => {
          const c = ts.isExpressionStatement(later) && later.expression
          return !c || !ts.isCallExpression(c) || !states.some(s => s !== outputState && s.setter === identifier(c.expression)) ||
            c.arguments.some(arg => literal(arg) === undefined)
        })) continue
        for (const p of call.arguments[0].properties) {
          if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) continue
          const property = p.name.text
          if (call.arguments[0].properties.some(x => x !== p && (!ts.isPropertyAssignment(x) || identifier(x.name) === property))) continue
          const message = messageFor(p.initializer, branch, i.observation.label, scope, resolve, findMessageId)
          if (!message) continue
          const values = new Map(scope).set(outputState.name, {[property]: outputToken})
          for (const renderer of renders) {
            const props = attributes(renderer, expr => readFieldValue(expr, values, resolve))
            if (!props || props.hidden || props.inert || props.style || props['aria-hidden'] === 'true' || props['aria-hidden'] === true) continue
            const passed = Object.keys(props).filter(key => props[key] === outputToken)
            if (!passed.length) continue
            const outputs = markup(element(renderer), values, resolve).outputs
            const outputImport = missingImport(renderer.tagName, resolve)
            if (outputImport ? passed.length !== 1 || !['title','message','text','body','description','label','content'].includes(passed[0]) : outputs.length !== 1) continue
            const target = outputImport ? renderer : outputs[0], control = button.node
            const controlSite = {path: control.getSourceFile().fileName, line: at(control)}
            const requirements = nativeFields.flatMap(f => f.requirements ?? [])
            if (button.specifier) requirements.push(`Confirm that ${button.specifier} exposes an enabled button named "${i.control.label}" from ${button.nameProp} and calls ${handlerName} through onClick.`)
            if (outputImport) requirements.push(`Confirm that ${outputImport} renders its ${passed[0]} prop as visible text.`)
            if (message.catalog && !message.catalog.importer) requirements.push(`Confirm that the component's translation provider loads ${message.catalog.path} for message ${message.catalog.key}.`)
            return {path: source.fileName, controlLine: at(click), handlerLine: at(handler), setterLine: at(call),
              rulePath: source.fileName, ruleLine: at(guard.stmt), renderPath: target.getSourceFile().fileName, renderLine: at(target),
              ...(button.specifier ? {controlProps: {...controlSite, import: button.specifier, name: button.nameProp, handler: 'onClick'}} : {nativeControl: controlSite}),
              ...(outputImport ? {messageProp: {import: outputImport, prop: passed[0]}} : {}),
              ...(nativeFields.length ? {nativeFields: nativeFields.map(f => ({path: f.path, line: f.line}))} : {}),
              ...(requirements.length ? {requirements: [...new Set(requirements)]} : {}),
              fixture: {visibleForm: [...conditions], config, populated: guards.slice(0,j).map(g => g.state), empty: guard.state,
                ...(guardedState.initial === undefined ? {initialCondition: `Choose route and configuration inputs that initialize ${guard.state} empty.`} : {}), ...message}}
          }
        }
      }
    }
  }
}

export function traceSubmitGuard(source, interaction, resolveImport, findMessageId) {
  if (interaction.action !== 'click' || interaction.control.kind !== 'getByRole' || interaction.control.role !== 'button' ||
      interaction.observation.kind !== 'getByText' || interaction.observation.matcher !== 'toBeVisible') return
  const candidates = []
  for (const form of descendants(source, n => jsxTag(n) && tag(n) === 'form')) {
    for (let owner = enclosing(form); owner; owner = enclosing(owner)) {
      if (!owner.body || !ts.isBlock(owner.body)) continue
      const handlers = new Set(declarations(owner).filter(d => fn(d.initializer)).map(d => identifier(d.name)))
      const conditions = new Set()
      if (!inRender(form, owner, conditions)) continue
      for (const click of descendants(element(form), n => jsxTag(n) && !!attr(n, 'onClick'))) {
        if (!inRender(click, owner, conditions)) continue
        const name = linkedForm(form, click, handlers)
        if (!name) continue
        const trace = guardTrace(source, form, owner, click, name, interaction, resolveImport, findMessageId, conditions)
        if (trace) candidates.push(trace)
      }
    }
  }
  return candidates.length === 1 ? candidates[0] : undefined
}
