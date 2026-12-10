import ts from 'typescript'
import { testApiBindings } from './scan-warnings.mjs'

/** @typedef {ts.CallExpression & {expression: ts.PropertyAccessExpression}} MethodCall */
/** @typedef {ts.ArrowFunction | ts.FunctionExpression} Callback */
/** @typedef {{kind:'getByRole', role:string, label:string} | {kind:'getByText'|'getByLabel'|'getByTestId', label:string, role?:undefined}} Selector */
/** @typedef {{route?:string, entryLink?:Selector, setupLine?:number}} Entry */
/** @typedef {{control:Selector} & ({value:string} | {populated:true})} FilledField */

/** @param {ts.Node | undefined} node */
const text = node => node && ts.isStringLiteralLike(node) && node.text.length <= 512 ? node.text : undefined
/** @param {ts.Node | undefined} node @returns {node is MethodCall} */
const direct = node => !!node && ts.isCallExpression(node) && !(node.flags & ts.NodeFlags.OptionalChain) &&
  ts.isPropertyAccessExpression(node.expression) && !(node.expression.flags & ts.NodeFlags.OptionalChain)
/** @param {ts.Node | undefined} node @returns {node is Callback} */
const fn = node => !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
/** @param {ts.SourceFile} source @param {ts.Node} node */
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

/** Recognize the e2e package's own test, expect, and fixture bindings.
 * @param {ts.SourceFile} source
 */
export function e2eReview(source) {
  const { api, declaration } = testApiBindings(source, 'e2e', undefined, false)
  /** @type {Map<ts.Node, (Entry|undefined)[]>} */
  const hooks = new Map()
  /** @param {ts.Expression} expression */
  const framework = expression => api(expression)?.join('.') ?? ''
  /** @param {ts.Expression} expression */
  const isTest = expression => ['test', 'test.only', 'test.skip', 'test.fixme'].includes(framework(expression))

  /** @param {ts.Expression} node @param {Callback} callback */
  function fixture(node, callback) {
    if (!node || !ts.isIdentifier(node)) return
    const binding = declaration(node)
    if (binding && ts.isBindingElement(binding) && !binding.dotDotDotToken && !binding.initializer &&
        binding.parent === callback.parameters[0]?.name) {
      const name = binding.propertyName ?? binding.name
      if (ts.isIdentifier(name)) return name.text
    }
  }
  /** @param {ts.Expression} node @param {Callback} callback @returns {Selector|undefined} */
  function locator(node, callback) {
    if (!direct(node) || fixture(node.expression.expression, callback) !== 'screen') return
    const kind = node.expression.name.text
    const [arg, name] = node.arguments
    const target = text(arg)
    const label = text(name)
    if (!target) return
    if (kind === 'getByRole' && node.arguments.length === 2 && label)
      return { kind, role: target, label }
    if ((kind === 'getByText' || kind === 'getByLabel' || kind === 'getByTestId') && node.arguments.length === 1)
      return { kind, label: target }
  }
  /** @param {ts.Statement} stmt */
  function awaited(stmt) {
    if (!ts.isExpressionStatement(stmt) || !ts.isAwaitExpression(stmt.expression)) return
    const call = stmt.expression.expression
    if (direct(call)) return call
  }
  /** @param {MethodCall} call @param {Callback} callback @returns {Entry|undefined} */
  function navigation(call, callback) {
    const method = call.expression.name.text
    const route = text(call.arguments[0])
    if (method === 'open' && fixture(call.expression.expression, callback) === 'app' &&
        call.arguments.length === 1 && route && /^\/(?!\/)/.test(route))
      return { route, setupLine: line(source, call) }
    const link = locator(call.expression.expression, callback)
    if (method === 'tap' && !call.arguments.length && link?.role === 'link')
      return { entryLink: link, setupLine: line(source, call) }
  }
  /** @param {ts.CallExpression} call */
  function registerHook(call) {
    const name = framework(call.expression)
    if (!['test.beforeEach', 'test.beforeAll', 'test.use', 'test.skip', 'test.fixme'].includes(name)) return
    if (['test.skip', 'test.fixme'].includes(name) && fn(call.arguments.at(-1))) return
    const scope = ts.findAncestor(call, n => ts.isFunctionLike(n) || ts.isSourceFile(n))
    if (!scope || (!fn(scope) && !ts.isSourceFile(scope))) return
    const callback = call.arguments[0]
    let steps
    if (name === 'test.beforeEach' && call.arguments.length === 1 && fn(callback) && ts.isBlock(callback.body) &&
        ts.isExpressionStatement(call.parent) && call.parent.parent === (ts.isSourceFile(scope) ? scope : scope.body)) {
      steps = callback.body.statements.map(stmt => {
        const step = awaited(stmt)
        return step && navigation(step, callback)
      })
    }
    const previous = hooks.get(scope) ?? []
    hooks.set(scope, previous.concat(steps ?? [undefined]))
  }
  /** @param {ts.CallExpression} site @param {ts.FunctionLikeDeclaration} callback */
  function interactions(site, callback) {
    // Unknown options, shared callbacks, and conditional setup can select a different execution path.
    if (site.arguments.length !== 2 || site.arguments[1] !== callback || !fn(callback) || !ts.isBlock(callback.body) ||
        callback.body.statements.length > 100 || hooks.has(callback)) return []
    /** @type {ts.Node[]} */
    const scopes = [source]
    for (let parent = site.parent; parent && parent !== source; parent = parent.parent) {
      if (!ts.isFunctionLike(parent)) continue
      const suite = parent.parent
      if (!ts.isCallExpression(suite) || !['test.describe', 'test.describe.only'].includes(framework(suite.expression)) ||
          suite.arguments.length !== 2 || suite.arguments[1] !== parent) return []
      scopes.splice(1, 0, parent)
    }
    const setup = scopes.flatMap(scope => hooks.get(scope) ?? [])
    if (setup.some(step => !step)) return []
    let entry = setup.at(-1) ?? {}
    /** @type {{action:'click', control:Selector, fields:FilledField[], setupLine:number}|undefined} */
    let action
    /** @type {Selector|undefined} */
    let pageHeading
    /** @type {FilledField[]} */
    let fields = []
    const rows = []
    for (const stmt of callback.body.statements) {
      const call = awaited(stmt)
      if (!call) return []
      const method = call.expression.name.text
      const receiver = call.expression.expression
      const next = navigation(call, callback)
      if (next) {
        entry = next
        fields = []
        action = pageHeading = undefined
        continue
      }
      const control = locator(receiver, callback)
      if (control) {
        if (method === 'fill' && control.role === 'textbox' && call.arguments.length === 1 && !action) {
          if (fields.some(field => field.control.label === control.label)) return []
          const input = call.arguments[0]
          const literal = text(input)
          const account = ts.isPropertyAccessExpression(input) ? input.expression : undefined
          const credential = ts.isPropertyAccessExpression(input) && direct(account) && framework(account.expression) === 'credentials.user' &&
            !input.questionDotToken && ['username', 'password'].includes(input.name.text) &&
            account.arguments.length === 1 && text(account.arguments[0])
          if (literal === undefined && !credential) return []
          fields.push(literal === undefined ? { control, populated: true } : { control, value: literal })
          continue
        }
        if (method !== 'tap' || call.arguments.length || control.role !== 'button' || action) return []
        action = { action: 'click', control, fields, setupLine: line(source, call) }
        pageHeading = undefined
        continue
      }
      if (!ts.isCallExpression(receiver) || receiver.flags & ts.NodeFlags.OptionalChain ||
          framework(receiver.expression) !== 'expect' || receiver.arguments.length !== 1) return []
      const target = locator(receiver.arguments[0], callback)
      if (!target) return []
      const args = call.arguments
      if (method === 'toBeVisible' && !args.length && target.role === 'heading') {
        pageHeading = target
        continue
      }
      let observation
      if (method === 'toBeVisible' && !args.length) observation = { ...target, matcher: method }
      else if (method === 'toHaveAttribute' && args.length === 2 && text(args[0]) && text(args[1]) !== undefined)
        observation = { ...target, matcher: method, attribute: text(args[0]), value: text(args[1]) }
      else if (method === 'toBeEditable' && !args.length && target.role === 'textbox') {
        if (pageHeading && !action && !fields.length) rows.push({
          ...entry, action: 'inspect', control: target, fields: [], pageHeading,
          observation: { ...target, matcher: method }, setupLine: entry.setupLine ?? line(source, call),
          assertionLine: line(source, call),
        })
        continue
      } else return []
      if (action) rows.push({ ...entry, ...action, observation, assertionLine: line(source, call) })
    }
    return rows
  }
  return { isTest, registerHook, interactions }
}
