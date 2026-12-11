import ts from 'typescript'
import { attr, attributeNames, identifier, jsxTag, line, literal, matches, tag, unknown, unwrap } from './trace-client-jsx.mjs'

const formatter = Symbol('intl formatter')
const record = value => value !== null && typeof value === 'object'
const fn = n => n && (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n))

function binds(pattern, name) {
  return ts.isIdentifier(pattern) ? pattern.text === name : pattern.elements?.some(e => ts.isBindingElement(e) && binds(e.name, name))
}

function binding(name, at) {
  for (let n = at; n; n = n.parent) {
    if (fn(n)) {
      const parameter = n.parameters.find(p => binds(p.name, name))
      if (parameter) return parameter
    }
    for (const s of n.statements ?? []) {
      if (ts.isVariableStatement(s)) {
        const d = s.declarationList.declarations.find(d => binds(d.name, name))
        if (d) return d
      } else if (ts.isFunctionDeclaration(s) && s.name?.text === name) return s
      else if (ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly) {
        const c = s.importClause, bs = c?.namedBindings
        if (c?.name?.text === name || (bs && ts.isNamespaceImport(bs) && bs.name.text === name)) return c
        if (bs && ts.isNamedImports(bs)) {
          const item = bs.elements.find(e => !e.isTypeOnly && e.name.text === name)
          if (item) return item
        }
      }
    }
  }
}

export function reactStateBindings(owner, source, includeDynamic = false) {
  const hooks = new Set(), namespaces = new Set()
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== 'react' || stmt.importClause?.isTypeOnly) continue
    const clause = stmt.importClause
    if (clause?.name) namespaces.add(clause)
    const bindings = clause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(clause)
    if (bindings && ts.isNamedImports(bindings))
      for (const item of bindings.elements)
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === 'useState') hooks.add(item)
  }
  const states = []
  for (const stmt of owner.body.statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const decl of stmt.declarationList.declarations) {
      const init = decl.initializer
      if (!init || !ts.isCallExpression(init) || !ts.isArrayBindingPattern(decl.name)) continue
      const fn = init.expression
      const isHook = ts.isIdentifier(fn) ? hooks.has(binding(fn.text, fn)) :
        ts.isPropertyAccessExpression(fn) && ts.isIdentifier(fn.expression) && namespaces.has(binding(fn.expression.text, fn.expression)) && fn.name.text === 'useState'
      const [state, setter] = decl.name.elements
      if (!isHook || decl.name.elements.length !== 2 || !ts.isBindingElement(state) || !ts.isBindingElement(setter) ||
          !ts.isIdentifier(state.name) || !ts.isIdentifier(setter.name) ||
          init.arguments.length > 1 || (!includeDynamic && init.arguments.length === 0)) continue
      const initial = literal(init.arguments[0])
      if (initial !== undefined || includeDynamic) states.push({name: state.name.text, setter: setter.name.text, binding: setter.name, initial})
    }
  }
  return states
}

function imported(node, name, pkg) {
  const b = node && ts.isIdentifier(node) && binding(node.text, node)
  if (!b || !ts.isImportSpecifier(b) || (b.propertyName ?? b.name).text !== name) return false
  const spec = ts.findAncestor(b, ts.isImportDeclaration)?.moduleSpecifier
  return !!spec && ts.isStringLiteralLike(spec) && spec.text === pkg
}

function exported(source, name) {
  for (const s of source.statements) {
    if (name === 'default' && ts.isExportAssignment(s) && !s.isExportEquals) {
      const v = unwrap(s.expression)
      return ts.isIdentifier(v) ? binding(v.text, v) : v
    }
    if (!s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    if (ts.isFunctionDeclaration(s) && (s.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : s.name?.text) === name) return s
    if (ts.isVariableStatement(s)) {
      const d = s.declarationList.declarations.find(d => identifier(d.name) === name)
      if (d) return d
    }
  }
}

export function missingImport(name, resolveImport) {
  const declaration = name && ts.isIdentifier(name) && binding(name.text, name)
  if (!declaration || !(ts.isImportSpecifier(declaration) || ts.isImportClause(declaration))) return
  const specifier = ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier
  if (specifier && ts.isStringLiteralLike(specifier) && resolveImport.missing?.(name.getSourceFile(), specifier.text))
    return specifier.text
}


function resolveDeclaration(node, resolveImport) {
  if (!node || !ts.isIdentifier(node)) return
  const b = binding(node.text, node)
  if (!b || !(ts.isImportSpecifier(b) || ts.isImportClause(b))) return b
  const statement = ts.findAncestor(b, ts.isImportDeclaration)
  if (!statement || !ts.isStringLiteralLike(statement.moduleSpecifier)) return
  const source = resolveImport(node.getSourceFile(), statement.moduleSpecifier.text)
  return source && exported(source, ts.isImportSpecifier(b) ? (b.propertyName ?? b.name).text : 'default')
}

function initializer(d) {
  return d && ts.isVariableDeclaration(d) && (d.parent.flags & ts.NodeFlags.Const) ? unwrap(d.initializer) : d
}

function componentBinding(node, resolveImport) {
  const d = initializer(resolveDeclaration(node.tagName, resolveImport))
  if (fn(d)) return {owner: d}
  if (!d || !ts.isCallExpression(d) || d.arguments.length !== 1) return
  const callee = d.expression
  const b = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && binding(callee.expression.text, callee)
  const kind = ['forwardRef', 'memo'].find(name => imported(callee, name, 'react') ||
    (b && ts.isImportClause(b) && ts.isStringLiteralLike(b.parent.moduleSpecifier) &&
      b.parent.moduleSpecifier.text === 'react' && callee.name.text === name))
  if (!kind) return
  const arg = d.arguments[0]
  const owner = ts.isIdentifier(arg) ? initializer(resolveDeclaration(arg, resolveImport)) : arg
  if (fn(owner)) return {owner, kind}
}

export function wrappedComponent(node, resolveImport) {
  return componentBinding(node, resolveImport)?.owner
}

// Evaluate source expressions only in the proposed component fixture. Unsupported expressions stay unknown.
export function readFieldValue(expression, env, resolveImport, budget = {steps: 220}) {
  const read = (n, e = env) => readFieldValue(n, e, resolveImport, budget)
  const n = unwrap(expression)
  if (--budget.steps < 0 || !n) return unknown
  const constant = literal(n)
  if (constant !== undefined) return constant
  if (ts.isIdentifier(n)) {
    if (env.has(n.text)) return env.get(n.text)
    const b = binding(n.text, n)
    if (!b) return n.text === 'undefined' ? undefined : unknown
    if (ts.isVariableDeclaration(b) && ts.isObjectBindingPattern(b.name) && b.initializer && ts.isCallExpression(b.initializer) &&
        imported(b.initializer.expression, 'useIntl', 'react-intl') && b.name.elements.some(e =>
          identifier(e.name) === n.text && identifier(e.propertyName ?? e.name) === 'formatMessage')) return formatter
    if (ts.isVariableDeclaration(b) && ts.isIdentifier(b.name) && (b.parent.flags & ts.NodeFlags.Const)) return read(b.initializer)
    return unknown
  }
  if (ts.isObjectLiteralExpression(n)) {
    const obj = Object.create(null)
    for (const p of n.properties) {
      if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return unknown
      obj[p.name.text] = read(p.initializer)
    }
    return obj
  }
  if (ts.isPropertyAccessExpression(n)) {
    const obj = read(n.expression)
    if (record(obj)) return obj[n.name.text]
    if (typeof obj === 'string') return n.name.text === 'length' ? obj.length : n.name.text in String.prototype ? unknown : undefined
    return unknown
  }
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
    const value = read(n.operand)
    return value === unknown ? unknown : !value
  }
  if (ts.isConditionalExpression(n)) {
    const cond = read(n.condition)
    return cond === unknown ? unknown : read(cond ? n.whenTrue : n.whenFalse)
  }
  if (ts.isBinaryExpression(n)) {
    const left = read(n.left)
    if (left === unknown) return unknown
    switch (n.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken: return left && read(n.right)
      case ts.SyntaxKind.BarBarToken: return left || read(n.right)
      case ts.SyntaxKind.QuestionQuestionToken: return left ?? read(n.right)
      case ts.SyntaxKind.EqualsEqualsEqualsToken: {
        const right = read(n.right)
        return right === unknown ? unknown : left === right
      }
      default: return unknown
    }
  }
  if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return unknown
  const args = n.arguments.map(a => read(a))
  if (args.some(a => a === unknown)) return unknown
  if (imported(n.expression, 'defineMessage', 'react-intl') && args.length === 1) return args[0]
  if (read(n.expression) === formatter && args.length === 1 && record(args[0]) &&
      typeof args[0].defaultMessage === 'string' && !/[{}]/.test(args[0].defaultMessage)) return args[0].defaultMessage
  if (n.expression.text === 'Boolean' && !binding('Boolean', n)) return Boolean(args[0])
  const f = initializer(resolveDeclaration(n.expression, resolveImport))
  if (!fn(f) || f.asteriskToken || f.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      !f.body || f.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return unknown
  const scope = new Map(f.parameters.map((p, i) => [p.name.text, args[i]]))
  if (!ts.isBlock(f.body)) return read(f.body, scope)
  for (const st of f.body.statements) {
    if (ts.isReturnStatement(st)) return st.expression ? read(st.expression, scope) : undefined
    if (!ts.isIfStatement(st) || st.elseStatement) return unknown
    const branch = ts.isBlock(st.thenStatement) && st.thenStatement.statements.length === 1
      ? st.thenStatement.statements[0] : st.thenStatement
    if (!ts.isReturnStatement(branch)) return unknown
    const cond = read(st.expression, scope)
    if (cond === unknown) return unknown
    if (cond) return branch.expression ? read(branch.expression, scope) : undefined
  }
  return unknown
}

export function attributes(node, read) {
  const props = Object.create(null)
  for (const p of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(p)) {
      const extra = read(p.expression)
      if (!record(extra)) return
      Object.assign(props, extra)
    } else {
      const n = p.initializer
      props[p.name.text] = n ? read(ts.isJsxExpression(n) ? n.expression : n) : true
    }
  }
  return props
}

export function propBindings(owner, props) {
  const parameter = owner.parameters[0]?.name
  const env = new Map()
  if (!parameter) return env
  if (ts.isIdentifier(parameter)) return env.set(parameter.text, props)
  if (!ts.isObjectBindingPattern(parameter)) return
  const rest = {...props}
  for (const p of parameter.elements) {
    if (!ts.isIdentifier(p.name)) return
    const name = identifier(p.propertyName ?? p.name)
    if (!name) return
    if (p.dotDotDotToken) env.set(p.name.text, rest)
    else {
      env.set(p.name.text, props[name] === undefined && p.initializer ? literal(p.initializer) ?? unknown : props[name])
      delete rest[name]
    }
  }
  return env
}

/**
 * @param {ts.JsxOpeningLikeElement} node
 * @param {ts.SourceFile} source
 * @param {import('./trace-client-component.mjs').Selector} selector
 * @param {(source: ts.SourceFile, specifier: string) => ts.SourceFile | undefined} resolveImport
 * @param {((expression: ts.Expression) => unknown)} [read]
 * @param {{path: string, line: number}} [priorNode]
 */
export function nativeField(node, source, selector, resolveImport, read, priorNode) {
  if (selector.kind !== 'getByRole' || selector.role !== 'textbox') return
  return fieldMatch(node, resolveImport, read, selector, priorNode)
}

// Keep a possible accessible name separate from evaluated values. An unavailable
// formatter can change the label, even when its input matches the browser test.
const possibleName = Symbol('unverified accessible name')
function formattedLabel(expression, env, resolveImport) {
  let call = expression
  if (ts.isIdentifier(call)) call = initializer(binding(call.text, call))
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.arguments.length !== 2 ||
      readFieldValue(call.arguments[0], env, resolveImport) !== formatter) return
  const specifier = missingImport(call.expression, resolveImport)
  if (!specifier) return
  const input = readFieldValue(call.arguments[1], env, resolveImport)
  const name = typeof input === 'string' ? input : input?.defaultMessage
  if (typeof name !== 'string' || !name || /[{}]/.test(name)) return
  return {[possibleName]: name, requirement: `Confirm that ${specifier} formats the accessible name as ${JSON.stringify(name)}.`}
}

// An explicit ref can identify the field read by a submit handler without a text selector.
export function emptyNativeRef(node, source, resolveImport) {
  if (!attr(node, 'ref')) return
  return fieldMatch(node, resolveImport, undefined, undefined, undefined)
}

function fieldMatch(node, resolveImport, read, selector, priorNode) {
  const reference = Symbol('submit field ref')
  const callRef = !selector && attr(node, 'ref')
  const callerRead = expression => callRef && expression === callRef ? reference :
    read ? read(expression) : readFieldValue(expression, new Map(), resolveImport)
  const props = attributes(node, callerRead)
  if (!props || (callRef && props.ref !== reference)) return
  const fields = []
  function collect(opening, values) {
    if (!values || ['aria-labelledby', 'hidden', 'style', 'inert', 'aria-hidden'].some(k => values[k] !== undefined)) return
    const type = values.type ?? 'text'
    const implicit = ['text', 'email', 'tel', 'url'].includes(type) ? 'textbox' : undefined
    const role = values.role ?? implicit
    const path = opening.getSourceFile().fileName, row = line(opening.getSourceFile(), opening)
    // Select the native field after the action. Its previous type can have a different role.
    if (!selector) {
      if (values.ref !== reference || !['text', 'email', 'tel', 'url', 'password', 'search'].includes(type) ||
          [values.value, values.defaultValue].some(v => v != null && v !== '') || values.required !== undefined ||
          ['pattern', 'min', 'max', 'step', 'minLength', 'maxLength'].some(k => values[k] !== undefined)) return
      fields.push({path, line: row})
      return
    }
    const label = values['aria-label'] ?? values.placeholder
    if (priorNode) {
      if (priorNode.path !== path || priorNode.line !== row) return
    } else {
      const name = label?.[possibleName] ?? label
      if (typeof name !== 'string' || !matches({name, role, label: name, tag: tag(opening), id: values.id,
        testId: values['data-testid'], nameAttr: values.name}, selector)) return
    }
    const writable = values.value === undefined || values.value === null
    const flags = [values.disabled, values.readOnly, values['aria-disabled'], values['aria-readonly']]
    const enabledForInput = flags.includes(unknown) ? undefined : !values.disabled && !values.readOnly &&
      ![true, 'true'].includes(values['aria-disabled']) && ![true, 'true'].includes(values['aria-readonly']) &&
      (tag(opening) === 'textarea' || implicit === 'textbox' || type === 'password')
    fields.push({path, line: row, type, enabledForInput, editable: writable ? enabledForInput : undefined,
      ...(label?.[possibleName] && !priorNode && {requirements: [label.requirement]})})
  }
  if (['input', 'textarea'].includes(tag(node))) collect(node, props)
  else {
    const wrapped = componentBinding(node, resolveImport)
    const owner = wrapped?.owner
    const passed = {...props}
    if (callRef) delete passed.ref
    const env = owner && propBindings(owner, passed)
    if (!env || !owner.body) return
    if (callRef) {
      const refParam = identifier(owner.parameters[1]?.name)
      if (wrapped.kind !== 'forwardRef' || !refParam) return
      env.set(refParam, reference)
    }
    const value = n => readFieldValue(n, env, resolveImport)
    let steps = 400, invalid = false
    function render(body) {
      if (--steps < 0 || !body) { invalid = true; return }
      body = unwrap(body)
      if (ts.isBlock(body)) {
        for (const st of body.statements) {
          if (ts.isIfStatement(st)) {
            const cond = value(st.expression)
            if (cond === unknown || st.elseStatement) { invalid = true; return }
            if (cond) return render(st.thenStatement)
          } else if (ts.isReturnStatement(st)) return render(st.expression)
          else if (!(ts.isVariableStatement(st) || ts.isExpressionStatement(st) || ts.isFunctionDeclaration(st))) { invalid = true; return }
        }
      } else if (ts.isReturnStatement(body)) render(body.expression)
      else if (ts.isJsxElement(body) || ts.isJsxSelfClosingElement(body) || ts.isJsxFragment(body)) {
        const opening = ts.isJsxElement(body) ? body.openingElement : body
        if (jsxTag(opening)) {
          if (['input', 'textarea'].includes(tag(opening))) {
            const label = attr(opening, 'aria-label')
            return collect(opening, attributes(opening, expression => {
              const result = value(expression)
              return result === unknown && selector && !priorNode && expression === label
                ? formattedLabel(expression, env, resolveImport) ?? unknown : result
            }))
          }
          if (!/^[a-z]/.test(tag(opening)) || attributeNames(opening).some(n => !n || ['hidden','style','inert','disabled','aria-hidden','aria-disabled','dangerouslySetInnerHTML'].includes(n))) return
        }
        for (const child of ts.isJsxSelfClosingElement(body) ? [] : body.children) {
          if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child)) render(child)
          if (!ts.isJsxExpression(child) || !child.expression) continue
          const expr = unwrap(child.expression)
          if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            const cond = value(expr.left)
            if (cond === unknown && /<(?:input|textarea)\b/.test(expr.right.getText())) { invalid = true; return }
            if (cond === true) render(expr.right)
          } else if (ts.isConditionalExpression(expr)) {
            const cond = value(expr.condition)
            if (cond === unknown && /<(?:input|textarea)\b/.test(expr.getText())) { invalid = true; return }
            if (cond !== unknown) render(cond ? expr.whenTrue : expr.whenFalse)
          } else if (ts.isCallExpression(expr) && !expr.arguments.length && ts.isIdentifier(expr.expression)) {
            const f = initializer(binding(expr.expression.text, expr))
            if (fn(f) && ts.findAncestor(f, n => n === owner)) render(f.body)
          }
        }
      }
    }
    render(owner.body)
    if (invalid) return
  }
  return fields.length === 1 ? fields[0] : undefined
}
