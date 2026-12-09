import ts from 'typescript'

const eventObject = Symbol('event')
const eventTarget = Symbol('event target')
const unknown = Symbol('unsupported source')
const scopes = new WeakMap()
const recordUses = new WeakMap()
const frozenRecords = new WeakSet()
const isFunction = node => node && (
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)
)
const line = node => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
const fact = (value, rule) => ({ value, rule })

function simpleRegexp(node, value) {
  if (typeof value !== 'string' || value.length > 128 || node.text.length > 128) throw unknown
  const match = /^\/(.+)\/([imu]*)$/.exec(node.text)
  if (!match) throw unknown
  // Bound matching work. Accept literal atoms, classes, anchors, and one quantifier.
  const atoms = match[1].replace(/\\[^1-9]|\[(?:\\.|[^\]\\])+\]/g, 'x')
  if (/[\\()|]/.test(atoms) || (atoms.match(/[+*?{]/g) ?? []).length > 1) throw unknown
  if (/\d{4,}/.test(atoms)) throw unknown
  try { return new RegExp(match[1], match[2]).test(value) } catch { throw unknown }
}

function binary(operator, left, right) {
  switch (operator) {
    case '===': return left === right
    case '!==': return left !== right
    case '<': return left < right
    case '<=': return left <= right
    case '>': return left > right
    case '>=': return left >= right
    case '&&': return left && right
    case '||': return left || right
    case '??': return left ?? right
    case '+': return left + right
    case '-': return left - right
    case '*': return left * right
    case '/': return left / right
    case '%': return left % right
    default: throw unknown
  }
}

// Resolve a name in its lexical scope. Bindings carry declaration identity across helpers.
function scopeNames(node) {
  const names = new Map()
  function bind(pattern, declaration) {
    if (ts.isIdentifier(pattern)) names.set(pattern.text, declaration)
    else if (ts.isArrayBindingPattern(pattern) || ts.isObjectBindingPattern(pattern))
      for (const element of pattern.elements) if (ts.isBindingElement(element)) bind(element.name, declaration)
  }
  if (isFunction(node)) for (const parameter of node.parameters) bind(parameter.name, parameter)
  for (const stmt of node.statements ?? []) {
    if (ts.isVariableStatement(stmt)) {
      for (const variable of stmt.declarationList.declarations) bind(variable.name, variable)
    } else if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause
      if (clause?.name) bind(clause.name, clause)
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
        for (const specifier of clause.namedBindings.elements) bind(specifier.name, specifier)
    } else if (stmt.name && ts.isIdentifier(stmt.name)) bind(stmt.name, stmt)
  }
  return names
}

// A captured const can refer to a mutable object. Accept only reads of primitive
// leaves in its defining file, or an explicitly frozen record of immutable values.
function readOnlyRecord(binding, record) {
  if (frozenRecords.has(record)) return true
  if (binding.parent.parent.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) return false
  if (!recordUses.has(binding)) {
    const uses = []
    function visit(node) {
      if (ts.isIdentifier(node) && node.text === binding.name.text && node !== binding.name) uses.push(node)
      ts.forEachChild(node, visit)
    }
    visit(binding.getSourceFile())
    recordUses.set(binding, uses)
  }
  return recordUses.get(binding).every(node => {
    let value = record
    while (value instanceof Map) {
      const parent = node.parent
      if (!(ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) || parent.expression !== node) return false
      const key = ts.isPropertyAccessExpression(parent) ? parent.name.text :
        ts.isStringLiteralLike(parent.argumentExpression) ? parent.argumentExpression.text : undefined
      if (key === undefined && [...value.values()].some(entry => entry.value instanceof Map)) return false
      value = key === undefined ? undefined : value.get(key)?.value
      node = parent
    }
    // These contexts consume a value. None can use the property as an assignment target.
    const parent = node.parent
    return ts.isReturnStatement(parent) || ts.isJsxExpression(parent) || ts.isVariableDeclaration(parent) ||
      ts.isConditionalExpression(parent) || ts.isTemplateSpan(parent) ||
      (ts.isCallExpression(parent) && parent.expression !== node) ||
      (ts.isBinaryExpression(parent) && (parent.left !== node || parent.operatorToken.kind < ts.SyntaxKind.FirstAssignment ||
        parent.operatorToken.kind > ts.SyntaxKind.LastAssignment))
  })
}

function unwrap(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
         ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)))
    node = node.expression
  return node
}

function scalar(value) {
  return value == null || ['string', 'number', 'boolean'].includes(typeof value)
}

/** @typedef {string | number | boolean | null | undefined} Scalar */
/** @typedef {{source: ts.SourceFile, resolveImport?: (source: ts.SourceFile, specifier: string) => ts.SourceFile | undefined}} SourceOptions */
/** @typedef {SourceOptions & {handler: ts.Expression, setter: string, field?: string, event: string,
 * inputValue?: string, otherSetters?: Map<string,string>, initialValue?: Scalar}} HandlerOptions */
/** @typedef {SourceOptions & {expression: ts.Expression, state?: string, value?: Scalar}} RenderOptions */
/** @typedef {{handlerPath: string, handlerLine: number, setterPath: string, setterLine: number, ruleLine: number, rulePath: string,
 * setterCalls: ts.CallExpression[], value: Scalar}} HandlerTrace */

// Interpret only the operations below. Inspect both branches and return the write for this input.
/** @overload @param {HandlerOptions & {mode: 'handler'}} options @returns {HandlerTrace | undefined} */
/** @overload @param {RenderOptions & {mode: 'render'}} options @returns {{value: Scalar} | undefined} */
/** @param {(HandlerOptions & {mode: 'handler'}) | (RenderOptions & {mode: 'render'})} options */
function interpret(options) {
  const {source, resolveImport} = options
  const action = options.mode === 'handler' ? options : undefined
  const render = options.mode === 'render' ? options : undefined
  const handler = action?.handler, setter = action?.setter, field = action?.field, inputValue = action?.inputValue
  const initialValue = options.mode === 'render' ? options.value : options.initialValue
  const setterCalls = new Set(), writes = []
  let steps = 0, checkingRequest = false
  function lookup(name, at) {
    for (let scope = at; scope; scope = scope.parent) {
      if (!(ts.isSourceFile(scope) || ts.isBlock(scope) || isFunction(scope))) continue
      if (!scopes.has(scope)) scopes.set(scope, scopeNames(scope))
      const declaration = scopes.get(scope).get(name)
      if (declaration) return declaration
    }
  }
  function declarationOf(identifier) {
    let declaration = lookup(identifier.text, identifier)
    if (!declaration) throw unknown
    if (ts.isImportClause(declaration) || ts.isImportSpecifier(declaration)) {
      const from = ts.findAncestor(declaration, ts.isImportDeclaration)
      if (!from || !ts.isStringLiteralLike(from.moduleSpecifier) || from.importClause?.isTypeOnly ||
          declaration.isTypeOnly || !from.moduleSpecifier.text.startsWith('.')) throw unknown
      const imported = resolveImport?.(identifier.getSourceFile(), from.moduleSpecifier.text)
      if (!imported) throw unknown
      const original = ts.isImportClause(declaration) ? 'default' : (declaration.propertyName ?? declaration.name).text
      for (const stmt of imported.statements) {
        if (!(ts.isVariableStatement(stmt) || ts.isFunctionDeclaration(stmt)) ||
            !stmt.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) continue
        if (ts.isFunctionDeclaration(stmt)) {
          const name = stmt.modifiers.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : stmt.name?.text
          if (name === original) return stmt
        }
        if (ts.isVariableStatement(stmt)) {
          const variable = stmt.declarationList.declarations.find(d => ts.isIdentifier(d.name) && d.name.text === original)
          if (variable) return variable
        }
      }
      throw unknown
    }
    return declaration
  }
  function functionOf(node) {
    node = unwrap(node)
    if (node && ts.isIdentifier(node)) node = declarationOf(node)
    if (node && ts.isVariableDeclaration(node) && node.parent.flags & ts.NodeFlags.Const) node = unwrap(node.initializer)
    if (!isFunction(node) || !node.body || node.asteriskToken ||
        node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.AsyncKeyword)) throw unknown
    return node
  }
  const stateSetters = new Map([...(action?.otherSetters?.keys() ?? []), ...(setter ? [setter] : [])]
    .map(name => [name, lookup(name, handler)]))
  const stateName = render?.state || (action && action.otherSetters?.get(action.setter))
  const stateDeclaration = stateName && lookup(stateName, render?.expression || handler)
  // During onChange the controlled value still belongs to the previous render.
  const fieldDeclaration = field && action?.event === 'onBlur' && lookup(field, handler)
  function changed(node, values) {
    const rules = values.map(value => value.rule).filter(Boolean)
    return rules.find(rule => rule.getSourceFile() !== source) || (rules.length ? node : undefined)
  }
  function valueOf(node, env, control, active) {
    if (++steps > 750 || !node) throw unknown
    node = unwrap(node)
    if (ts.isStringLiteralLike(node)) return fact(node.text)
    if (ts.isNumericLiteral(node)) return fact(Number(node.text))
    if (node.kind === ts.SyntaxKind.TrueKeyword) return fact(true)
    if (node.kind === ts.SyntaxKind.FalseKeyword) return fact(false)
    if (node.kind === ts.SyntaxKind.NullKeyword) return fact(null)
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined' && !lookup(node.text, node)) return fact(undefined)
      const binding = declarationOf(node)
      if (env.has(binding)) return env.get(binding)
      if (node.text === field && binding === fieldDeclaration && typeof inputValue === 'string') return fact(inputValue, node)
      if (node.text === stateName && binding === stateDeclaration && initialValue !== undefined) return fact(initialValue)
      if (ts.isVariableDeclaration(binding) && ts.isIdentifier(binding.name) && binding.parent.flags & ts.NodeFlags.Const) {
        if (env.has(ts.findAncestor(binding, isFunction))) throw unknown
        const result = valueOf(binding.initializer, env, control, active)
        if (result.value instanceof Map && !readOnlyRecord(binding, result.value)) throw unknown
        return result
      }
      throw unknown
    }
    const read = expr => valueOf(expr, env, control, active)
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text, rule
      for (const span of node.templateSpans) {
        const part = read(span.expression)
        if (!scalar(part.value) || text.length > 4096) throw unknown
        text += String(part.value) + span.literal.text
        rule ||= part.rule
      }
      return fact(text, rule)
    }
    if (ts.isObjectLiteralExpression(node)) {
      const properties = new Map()
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) throw unknown
        properties.set(property.name.text, read(property.initializer))
      }
      return fact(properties)
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = read(node.expression)
      const key = ts.isPropertyAccessExpression(node) ? fact(node.name.text) : read(node.argumentExpression)
      const property = key.value
      if (owner.value === eventObject && ['target', 'currentTarget'].includes(property)) return fact(eventTarget)
      if (owner.value === eventTarget && property === 'value' && typeof inputValue === 'string') return fact(inputValue, node)
      if (typeof owner.value === 'string' && property === 'length') return fact(owner.value.length, owner.rule)
      if (owner.value instanceof Map && owner.value.has(property)) {
        const entry = owner.value.get(property)
        return fact(entry.value, key.rule || entry.rule)
      }
      throw unknown
    }
    if (ts.isBinaryExpression(node)) {
      const left = read(node.left), operator = node.operatorToken.getText()
      if (!scalar(left.value)) throw unknown
      const runs = operator === '&&' ? !!left.value : operator === '||' ? !left.value :
        operator === '??' ? left.value == null : true
      const guard = ['&&', '||', '??'].includes(operator) && left.rule
      const right = valueOf(node.right, env, guard || control, active && runs)
      if (!scalar(right.value)) throw unknown
      const result = binary(operator, left.value, right.value)
      if (typeof result === 'string' && result.length > 4096) throw unknown
      return fact(result, runs ? changed(node, [left, right]) : left.rule)
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const operand = read(node.operand)
      if (!scalar(operand.value)) throw unknown
      if (node.operator === ts.SyntaxKind.ExclamationToken) return fact(!operand.value, changed(node, [operand]))
      if (node.operator === ts.SyntaxKind.MinusToken) return fact(-operand.value, changed(node, [operand]))
      if (node.operator === ts.SyntaxKind.PlusToken) return fact(+operand.value, changed(node, [operand]))
      throw unknown
    }
    if (ts.isConditionalExpression(node)) {
      const test = read(node.condition)
      if (!scalar(test.value)) throw unknown
      const pass = valueOf(node.whenTrue, env, test.rule || control, active && !!test.value)
      const fail = valueOf(node.whenFalse, env, test.rule || control, active && !test.value)
      const selected = test.value ? pass : fail
      return fact(selected.value, test.rule || selected.rule)
    }
    if (!ts.isCallExpression(node)) throw unknown
    const callee = node.expression
    if (ts.isIdentifier(callee) && stateSetters.has(callee.text) &&
        stateSetters.get(callee.text) && lookup(callee.text, node) === stateSetters.get(callee.text)) {
      if (checkingRequest || node.arguments.length !== 1) throw unknown
      const argument = unwrap(node.arguments[0])
      const result = isFunction(argument)
        ? invoke(functionOf(argument), [fact(initialValue)], env, control, active && callee.text === setter)
        : read(argument)
      if (!scalar(result.value) || (isFunction(argument) && (callee.text !== setter || initialValue === undefined))) throw unknown
      if (callee.text === setter) {
        setterCalls.add(node)
        if (active) writes.push({ node, result: fact(result.value, result.rule || control) })
      }
      return fact(undefined)
    }
    const args = node.arguments.map(read)
    if (ts.isPropertyAccessExpression(callee)) {
      if (callee.name.text === 'freeze' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object' &&
          !lookup('Object', node) && args.length === 1 && args[0].value instanceof Map &&
          [...args[0].value.values()].every(item => scalar(item.value) || frozenRecords.has(item.value))) {
        frozenRecords.add(args[0].value)
        return args[0]
      }
      if (callee.name.text === 'test' && ts.isRegularExpressionLiteral(callee.expression) && args.length === 1)
        return fact(simpleRegexp(callee.expression, args[0].value), changed(node, args))
      const owner = read(callee.expression)
      if (typeof owner.value !== 'string') throw unknown
      const operation = callee.name.text
      if (['trim', 'toLowerCase', 'toUpperCase'].includes(operation) && !args.length)
        return fact(owner.value[operation](), changed(node, [owner]))
      if (['includes', 'startsWith', 'endsWith'].includes(operation) && args.length === 1 && typeof args[0].value === 'string')
        return fact(owner.value[operation](args[0].value), changed(node, [owner, ...args]))
      throw unknown
    }
    if (ts.isIdentifier(callee) && callee.text === 'Number' && !lookup('Number', node) &&
        args.length === 1 && scalar(args[0].value)) return fact(Number(args[0].value), changed(node, args))
    return invoke(functionOf(callee), args, env, control, active)
  }
  function invoke(fn, args, parentEnv, control, active) {
    if (++steps > 750) throw unknown
    const env = new Map(parentEnv)
    env.set(fn, fact(undefined))
    for (const [i, parameter] of fn.parameters.entries()) {
      if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer) throw unknown
      env.set(parameter, args[i] ?? fact(undefined))
    }
    return ts.isBlock(fn.body)
      ? statements(fn.body.statements, env, control, active).returned ?? fact(undefined)
      : valueOf(fn.body, env, control, active)
  }
  function statements(body, env, control, active) {
    let returned
    for (const statement of body) {
      if (++steps > 750) throw unknown
      const live = active && !returned
      if (ts.isReturnStatement(statement)) {
        const result = statement.expression ? valueOf(statement.expression, env, control, live) : fact(undefined)
        returned ??= fact(result.value, result.rule || control)
      } else if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
        for (const variable of statement.declarationList.declarations) {
          if (!ts.isIdentifier(variable.name)) throw unknown
          if (!isFunction(variable.initializer)) env.set(variable, valueOf(variable.initializer, env, control, live))
        }
      } else if (ts.isExpressionStatement(statement)) {
        const node = unwrap(statement.expression)
        const request = ts.isVoidExpression(node) ? unwrap(node.expression) : node
        if (action && ts.isCallExpression(request) && ts.isIdentifier(request.expression) &&
            request.expression.text === 'fetch' && !lookup('fetch', request)) {
          // A discarded promise cannot supply data to this render. Its arguments can still run code.
          if (checkingRequest || request.arguments.length < 1 || request.arguments.length > 2) throw unknown
          checkingRequest = true
          const args = request.arguments.map(arg => valueOf(arg, env, control, live))
          checkingRequest = false
          if (typeof args[0].value !== 'string' || (args[1] && !(args[1].value instanceof Map))) throw unknown
        } else valueOf(statement.expression, env, control, live)
      } else if (ts.isIfStatement(statement)) {
        const test = valueOf(statement.expression, env, control, live)
        if (!scalar(test.value)) throw unknown
        const branch = (part, selected) => part && statements(ts.isBlock(part) ? part.statements : [part],
          new Map(env), test.rule || control, live && selected)
        const yes = branch(statement.thenStatement, !!test.value)
        const no = branch(statement.elseStatement, !test.value)
        returned ??= (test.value ? yes : no)?.returned
        if (yes?.returned || no?.returned) control = test.rule || control
      } else if (!ts.isFunctionDeclaration(statement) && !ts.isEmptyStatement(statement)) throw unknown
    }
    return { returned }
  }
  try {
    if (render) {
      const result = valueOf(render.expression, new Map(), undefined, true)
      return scalar(result.value) ? { value: result.value } : undefined
    }
    const fn = functionOf(handler)
    if (!action || !stateSetters.get(action.setter) || fn.parameters.length > 1) return
    invoke(fn, [fact(eventObject)], new Map(), undefined, true)
    if (writes.length !== 1) return
    const [{ node, result }] = writes
    if (action.event !== 'onClick' && !result.rule) return
    const rule = result.rule || node
    return {
      handlerPath: fn.getSourceFile().fileName, handlerLine: line(fn),
      setterPath: node.getSourceFile().fileName, setterLine: line(node),
      rulePath: rule.getSourceFile().fileName, ruleLine: line(rule),
      setterCalls: [...setterCalls], value: result.value,
    }
  } catch (error) {
    if (error !== unknown) throw error
  }
}

/** @param {HandlerOptions} options */
export function traceClientHandler(options) {
  return interpret({ ...options, mode: 'handler' })
}

/** @param {RenderOptions} options */
export function clientRenderValue(options) {
  return interpret({ ...options, mode: 'render' })
}
