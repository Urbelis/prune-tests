import ts from 'typescript'
import { emptyNativeRef, nativeField } from './trace-client-field.mjs'
import { attr, attributeNames, contents, element, identifier, line, literal, matches, tag, unwrap, walk } from './trace-client-jsx.mjs'

const property = node => node && ts.isPropertyAccessExpression(node) ? node.name.text : undefined
const thisMember = node => property(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword ? property(node) : undefined
const stateKey = node => property(node) && thisMember(node.expression) === 'state' ? property(node) : undefined

// Only descend through DOM children present in the returned tree. A JSX value in a prop,
// callback, or conditional does not establish that the node appears in the form.
function rendered(root) {
  const nodes = []
  function visit(expr) {
    const node = unwrap(expr)
    if (!node) return
    const start = opening(node)
    if (start && hasAttr(start, ['hidden', 'style', 'inert', 'aria-hidden', 'aria-disabled', 'onSubmitCapture', 'onClickCapture', 'onClick'])) return
    nodes.push(node)
    if (ts.isJsxExpression(node)) visit(node.expression)
    if (ts.isJsxFragment(node) || ts.isJsxElement(node) && /^[a-z]/.test(tag(node.openingElement))) {
      for (const child of node.children) visit(child)
    }
  }
  visit(root)
  return nodes
}

function contains(node, predicate) {
  let found = false
  walk(node, n => { if (predicate(n)) found = true })
  return found
}

function opening(node) {
  if (!node) return
  if (ts.isJsxElement(node)) return node.openingElement
  if (ts.isJsxSelfClosingElement(node)) return node
}

function hasAttr(node, names) {
  return attributeNames(node).some(name => !name || names.includes(name))
}

function imported(source, moduleName, exportName) {
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== moduleName || stmt.importClause?.isTypeOnly) continue
    const bindings = stmt.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      const match = bindings.elements.find(e => !e.isTypeOnly && (e.propertyName ?? e.name).text === exportName)
      if (match) return match.name.text
    }
  }
}

function uiText(node, formatted) {
  if (formatted && tag(node) === formatted && !hasAttr(node, ['values', 'children'])) {
    return literal(attr(node, 'defaultMessage'))
  }
  if (!/^[a-z]/.test(tag(node))) return
  const plain = contents(element(node))
  if (plain) return plain
  const children = element(node).children?.filter(c => !(ts.isJsxText(c) && !c.text.trim()))
  const child = children?.length === 1 && opening(children[0])
  if (child && formatted && tag(child) === formatted) return uiText(child, formatted)
}

function formRef(expr) {
  let node = expr
  while (node && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['trim', 'toLowerCase'].includes(node.expression.name.text) &&
      !node.arguments.length) node = node.expression.expression
  if (property(node) !== 'value') return
  const current = node.expression
  const unwrapped = ts.isNonNullExpression(current) ? current.expression : current
  return property(unwrapped) === 'current' ? thisMember(unwrapped.expression) : undefined
}

function emptyBranch(condition, field) {
  let node = unwrap(condition)
  while (node && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) node = unwrap(node.left)
  return node && ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken &&
    identifier(node.operand) === field
}

function displayedState(method, root, key) {
  const visible = rendered(root)
  const direct = visible.find(node => stateKey(node) === key)
  if (direct) return direct
  // let message = null; if (this.state.error) message = <label>{this.state.error}</label>
  for (const [i, stmt] of method.body.statements.entries()) {
    if (!ts.isIfStatement(stmt) || stmt.elseStatement || stateKey(stmt.expression) !== key) continue
    const [set, ...more] = ts.isBlock(stmt.thenStatement) ? stmt.thenStatement.statements : [stmt.thenStatement]
    if (!set || more.length || !ts.isExpressionStatement(set) || !ts.isBinaryExpression(set.expression)) continue
    const { left, operatorToken, right } = set.expression
    const name = identifier(left)
    if (!name || operatorToken.kind !== ts.SyntaxKind.EqualsToken || !rendered(right).some(node => stateKey(node) === key)) continue
    const prior = method.body.statements[i - 1]
    if (!prior || !ts.isVariableStatement(prior) || !prior.declarationList.declarations.some(d =>
      identifier(d.name) === name && d.initializer?.kind === ts.SyntaxKind.NullKeyword)) continue
    // A later reassignment would invalidate the link between the state and the rendered variable.
    if (method.body.statements.slice(i + 1, -1).some(s => contains(s, n =>
      ts.isBinaryExpression(n) && identifier(n.left) === name))) continue
    const display = visible.find(n => identifier(n) === name)
    if (display) return display
  }
}

// Match the synchronous validation path before the first service call. On empty input,
// the left operand in "!value || ..." short-circuits the rest of the condition.
function submitTrace(source, cls, method, root, form, button, interaction, formatted, resolveImport) {
  const type = attr(button, 'type')
  if (interaction.action !== 'click' || interaction.fields?.length || interaction.observation.kind !== 'getByText' ||
      interaction.observation.matcher !== 'toBeVisible' || hasAttr(button, ['disabled', 'role', 'onClick', 'form']) ||
      type && literal(type) !== 'submit') return
  const label = attr(button, 'aria-label')
  if (hasAttr(button, ['aria-labelledby']) || !matches({role: 'button',
    name: label ? literal(label) : uiText(button, formatted)}, interaction.control)) return
  const name = thisMember(attr(form, 'onSubmit'))
  const member = name && cls.members.find(m => identifier(m.name) === name)
  const handler = member?.initializer
  if (!handler || !ts.isArrowFunction(handler) || !ts.isBlock(handler.body)) return
  const [first, read, guard] = handler.body.statements
  const event = identifier(handler.parameters[0]?.name)
  if (!event || !first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression) ||
      !ts.isPropertyAccessExpression(first.expression.expression) || first.expression.expression.name.text !== 'preventDefault' ||
      identifier(first.expression.expression.expression) !== event || first.expression.arguments.length) return
  if (!read || !ts.isVariableStatement(read) || !(read.declarationList.flags & ts.NodeFlags.Const) ||
      read.declarationList.declarations.length !== 1 || !guard || !ts.isIfStatement(guard)) return
  const field = read.declarationList.declarations[0]
  const ref = formRef(field.initializer)
  if (!ref || !ts.isIdentifier(field.name) || !emptyBranch(guard.expression, field.name.text)) return
  const refMember = cls.members.find(m => identifier(m.name) === ref)
  const refInit = refMember?.initializer
  if (!refInit || !ts.isCallExpression(refInit) || refInit.arguments.length) return
  const factory = refInit.expression
  const createRef = identifier(factory) ? imported(source, 'react', 'createRef') === identifier(factory) :
    ts.isPropertyAccessExpression(factory) && factory.name.text === 'createRef' && reactNamespace(source, identifier(factory.expression))
  if (!createRef) return
  const formControls = rendered(element(form)).map(opening).filter(n => n !== undefined)
  const fields = formControls.filter(n => thisMember(attr(n, 'ref')) === ref)
  const [fieldNode] = fields
  if (fields.length !== 1 || hasAttr(fieldNode, ['value', 'defaultValue', 'required'])) return
  const native = emptyNativeRef(fieldNode, source, resolveImport)
  if (!native) return
  if (formControls.some(n => n !== fieldNode && (hasAttr(n, ['required', 'pattern', 'min', 'max']) ||
      (/^[A-Z]/.test(tag(n)) && tag(n) !== formatted)))) return
  // Other uses can prefill or replace the ref before the browser submits the form.
  if (contains(cls, n => thisMember(n) === ref && !(n.pos >= read.pos && n.end <= read.end ||
      n.pos >= fieldNode.pos && n.end <= fieldNode.end))) return
  const body = guard.thenStatement
  if (!ts.isBlock(body) || body.statements.length !== 2) return
  const [update, exit] = body.statements
  if (!ts.isReturnStatement(exit) || exit.expression || !ts.isExpressionStatement(update)) return
  const call = update.expression
  if (!ts.isCallExpression(call) || thisMember(call.expression) !== 'setState' || call.arguments.length !== 1 ||
      !ts.isObjectLiteralExpression(call.arguments[0]) || call.arguments[0].properties.length !== 1) return
  const assignment = call.arguments[0].properties[0]
  if (!ts.isPropertyAssignment(assignment) || !identifier(assignment.name)) return
  const message = opening(unwrap(assignment.initializer))
  const text = literal(assignment.initializer) ?? (message && uiText(message, formatted))
  if (!text || !matches({text}, interaction.observation)) return
  const display = displayedState(method, root, identifier(assignment.name))
  if (!display) return
  return {path: source.fileName, controlLine: line(source, button), handlerLine: line(source, handler),
    setterLine: line(source, update), fieldPath: native.path, fieldLine: native.line, rulePath: source.fileName, ruleLine: line(source, guard), renderLine: line(source, display)}
}

function reactClass(source, node) {
  if (!ts.isClassDeclaration(node)) return false
  const base = node.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression
  if (!base) return false
  if (ts.isIdentifier(base)) return ['Component', 'PureComponent'].some(n => imported(source, 'react', n) === base.text)
  if (!ts.isPropertyAccessExpression(base) || !['Component', 'PureComponent'].includes(base.name.text) ||
      !ts.isIdentifier(base.expression)) return false
  return reactNamespace(source, base.expression.text)
}

function reactNamespace(source, namespace) {
  if (!namespace) return false
  return source.statements.some(stmt => ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === 'react' &&
    !stmt.importClause?.isTypeOnly && [stmt.importClause?.name?.text,
      stmt.importClause?.namedBindings && ts.isNamespaceImport(stmt.importClause.namedBindings) &&
      stmt.importClause.namedBindings.name.text].includes(namespace))
}

export function traceClassForm(source, interaction, resolveImport) {
  if (!['click', 'inspect'].includes(interaction.action) || !source.statements.some(ts.isClassDeclaration)) return
  const formatted = imported(source, 'react-intl', 'FormattedMessage')
  const traces = []
  for (const cls of source.statements.filter(node => reactClass(source, node))) {
    const method = cls.members.find(m => ts.isMethodDeclaration(m) && identifier(m.name) === 'render')
    const result = method?.body?.statements.at(-1)
    if (!result || !ts.isReturnStatement(result) || !result.expression ||
        method.body.statements.slice(0, -1).some(stmt => contains(stmt, ts.isReturnStatement))) continue
    const root = unwrap(result.expression)
    const tags = rendered(root).map(opening).filter(Boolean)
    const forms = tags.filter(n => tag(n) === 'form')
    for (const form of forms) {
      if (hasAttr(form, ['hidden', 'style', 'onSubmitCapture'])) continue
      const controls = rendered(element(form)).map(opening).filter(n => n !== undefined)
      if (controls.some(n => tag(n) === 'fieldset' && hasAttr(n, ['disabled']))) continue
      if (interaction.action === 'inspect' && interaction.observation.matcher === 'toBeEditable' && interaction.pageHeading &&
          tags.some(n => (/^h[1-6]$/.test(tag(n)) || tag(n) === formatted && /^h[1-6]$/.test(String(literal(attr(n, 'tagName'))))) &&
            matches({role: 'heading', name: uiText(n, formatted)}, interaction.pageHeading))) {
        for (const field of controls) {
          if (!['input', 'textarea'].includes(tag(field)) && !/^[A-Z]/.test(tag(field)) ||
              hasAttr(field, ['value', 'disabled', 'readOnly'])) continue
          const native = nativeField(field, source, interaction.observation, resolveImport)
          if (native?.editable !== true) continue
          traces.push({path: source.fileName, controlLine: line(source, field), rulePath: native.path,
            ruleLine: native.line, renderPath: native.path, renderLine: native.line,
            ...(native.requirements && {requirements: native.requirements})})
        }
      }
      for (const button of controls.filter(n => tag(n) === 'button')) {
        const trace = submitTrace(source, cls, method, root, form, button, interaction, formatted, resolveImport)
        if (trace) traces.push(trace)
      }
    }
  }
  return traces.length === 1 ? traces[0] : undefined
}
