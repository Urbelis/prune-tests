import ts from 'typescript'

/** @typedef {{ line: number, column: number, message: string } & (
 *   { kind: 'focused-test' | 'discarded-async-assertion', level: 'high' } |
 *   { kind: 'fixed-browser-wait', level: 'medium' }
 * )} TestWarning */

/** @typedef {ts.ArrowFunction | ts.FunctionDeclaration | ts.FunctionExpression} TestCallback */

const runners = {
  jest: {
    modules: ['@jest/globals'],
    test: /^(?:(test|it|fit)(\.concurrent)?(\.only)?(\.failing)?(\.each)?|beforeEach|afterEach|beforeAll|afterAll)$/,
    suite: /^f?describe(\.only)?(\.each)?$/,
  },
  playwright: {
    modules: ['@playwright/test', 'playwright/test'],
    test: /^test(\.(only|fail(\.only)?|beforeEach|afterEach|beforeAll|afterAll))?$/,
    suite: /^test\.describe(\.(only|skip|fixme|(parallel|serial)(\.only)?))?$/,
  },
  vitest: {
    modules: ['vitest'],
    test: /^(test|it)(\.(only|concurrent|sequential|fails))*(\.(each|for))?$/,
    suite: /^(suite|describe)(\.(only|concurrent|sequential|shuffle))*(\.(each|for))?$/,
  },
}

/** @param {ts.Node} node */
function staticName(node) {
  return ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : undefined
}

/** @param {ts.Declaration | undefined} binding */
function importOrigin(binding) {
  if (!binding || !(ts.isImportSpecifier(binding) || ts.isNamespaceImport(binding) || ts.isImportClause(binding))) return
  const clause = ts.isImportClause(binding) ? binding : ts.isImportSpecifier(binding) ? binding.parent.parent : binding.parent
  const specifier = clause.parent.moduleSpecifier
  if (!ts.isStringLiteralLike(specifier)) return
  const name = ts.isImportSpecifier(binding) ? (binding.propertyName ?? binding.name).text :
    ts.isNamespaceImport(binding) ? '*' : 'default'
  return { module: specifier.text, name, typeOnly: clause.isTypeOnly || (ts.isImportSpecifier(binding) && binding.isTypeOnly) }
}

// Resolve local names without reading a project, its imports, or its compiler settings.
/** @param {ts.SourceFile} source */
function localSymbols(source) {
  const options = { allowJs: true, noLib: true, noResolve: true, types: [] }
  /** @type {ts.CompilerHost} */
  const host = {
    getSourceFile: (name) => name === source.fileName ? source : undefined,
    getDefaultLibFileName: () => '',
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === source.fileName,
    readFile: (name) => name === source.fileName ? source.text : undefined,
    writeFile: () => {},
  }
  return ts.createProgram([source.fileName], options, host).getTypeChecker()
}

/** @param {ts.Expression} node */
function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
    node = node.expression
  }
  return node
}

/** @param {ts.Expression} node */
function properties(node) {
  const members = []
  node = unwrap(node)
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (ts.isPropertyAccessExpression(node)) members.unshift(node.name.text)
    else {
      const key = node.argumentExpression
      if (!ts.isStringLiteralLike(key) || key.text.includes('.')) return
      members.unshift(key.text)
    }
    node = unwrap(node.expression)
  }
  return { root: node, members }
}

/** @param {ts.Node} node */
const inlineFunction = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node)

/** @param {ts.Expression | undefined} options */
function preservesPageFixture(options) {
  options = options && unwrap(options)
  return !!options && ts.isObjectLiteralExpression(options) && options.properties.every((property) => {
    const name = property.name && staticName(property.name)
    return name !== undefined && name !== 'page'
  })
}

/** Resolve framework bindings for both test files and exported fixture declarations.
 * @param {ts.SourceFile} source
 * @param {keyof typeof runners | 'e2e'} runner
 * @param {(specifier: string, name: string, standardPage: boolean) => boolean} [isFixtureTest]
 * @param {boolean} [allowGlobals]
 */
export function testApiBindings(source, runner, isFixtureTest = () => false, allowGlobals = true) {
  const checker = localSymbols(source)
  const modules = runner === 'e2e' ? ['e2e'] : runners[runner].modules
  const supportsFixtures = runner === 'playwright' || runner === 'vitest'
  /** @param {ts.Identifier} id */
  function declaration(id) {
    const declarations = checker.getSymbolAtLocation(id)?.declarations
    return declarations?.length === 1 ? declarations[0] : undefined
  }

  /** @param {ts.Expression} node
   * @param {boolean} [requireStandardPage]
   * @param {Set<ts.Declaration>} [seen]
   * @returns {string[] | undefined}
   */
  function api(node, requireStandardPage = false, seen = new Set()) {
    const chain = properties(node)
    if (!chain) return
    if (supportsFixtures && ts.isCallExpression(chain.root)) {
      const extend = chain.root
      if (ts.isPropertyAccessExpression(extend.expression) && extend.expression.name.text === 'extend' &&
        extend.arguments.length === 1 && (!requireStandardPage || preservesPageFixture(extend.arguments[0])) &&
        api(extend.expression.expression, requireStandardPage, seen)?.join('.') === 'test') return ['test', ...chain.members]
      return
    }
    if (!ts.isIdentifier(chain.root)) return
    const { root, members } = chain
    const symbol = checker.getSymbolAtLocation(root)
    if (!symbol) return allowGlobals && runner !== 'playwright' ? [root.text, ...members] : undefined
    let binding = symbol.declarations?.length === 1 && symbol.declarations[0]
    if (binding && ts.isExportSpecifier(binding)) {
      const target = checker.getExportSpecifierLocalTargetSymbol(binding)
      binding = target?.declarations?.length === 1 && target.declarations[0]
    }
    if (!binding) return
    const origin = importOrigin(binding)
    if (origin) {
      if (origin.typeOnly) return
      const official = modules.includes(origin.module)
      if (origin.name === '*') return official ? members : undefined
      if (!official) return runner === 'playwright' && isFixtureTest(origin.module, origin.name, requireStandardPage) ? ['test', ...members] : undefined
      if (origin.name === 'default') return runner === 'playwright' ? ['test', ...members] : undefined
      return [origin.name, ...members]
    }
    if (supportsFixtures && ts.isVariableDeclaration(binding) && binding.parent.flags & ts.NodeFlags.Const) {
      if (!binding.initializer || seen.has(binding) || seen.size >= 16) return
      seen.add(binding)
      if (api(binding.initializer, requireStandardPage, seen)?.join('.') === 'test') return ['test', ...members]
      return
    }
    if (!ts.isBindingElement(binding) || !ts.isObjectBindingPattern(binding.parent)) return
    const variable = binding.parent.parent
    if (!ts.isVariableDeclaration(variable) || !(variable.parent.flags & ts.NodeFlags.Const)) return
    const initializer = variable.initializer
    const name = staticName(binding.propertyName ?? binding.name)
    if (name && initializer && ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression) &&
      initializer.expression.text === 'require' && !declaration(initializer.expression) &&
      initializer.arguments.length === 1 && ts.isStringLiteralLike(initializer.arguments[0]) &&
      modules.includes(initializer.arguments[0].text)) return [name, ...members]
  }

  return { checker, api, declaration }
}

/** Return source-based findings with one-based locations.
 * @param {import('typescript').SourceFile} source
 * @param {string} runner
 * @param {(moduleSpecifier: string, importedName: string, requireStandardPage: boolean) => boolean} [isFixtureTest]
 * @param {boolean} [allowGlobals]
 * @returns {TestWarning[]}
 */
export function testWarnings(source, runner, isFixtureTest = () => false, allowGlobals = true) {
  if (runner !== 'jest' && runner !== 'playwright' && runner !== 'vitest') return []
  if (!/only|fit|fdescribe|resolves|rejects|waitForTimeout/.test(source.text)) return []
  const { checker, api, declaration } = testApiBindings(source, runner, isFixtureTest, allowGlobals)
  const rules = runners[runner]
  /** @type {TestWarning[]} */
  const warnings = []
  const seenBodies = { skipped: new Set(), customPage: new Set(), standardPage: new Set() }
  const focusedCalls = new Set()
  /** @type {Map<TestCallback, boolean>} */
  const callbacks = new Map()

  /** @param {ts.Node} node */
  function location(node) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
    return { line: line + 1, column: character + 1 }
  }

  /** @param {ts.Expression} node */
  function callback(node) {
    node = unwrap(node)
    if (inlineFunction(node)) return node
    if (!ts.isIdentifier(node)) return
    const binding = declaration(node)
    if (binding && ts.isFunctionDeclaration(binding)) return binding
    if (binding && ts.isVariableDeclaration(binding) && binding.parent.flags & ts.NodeFlags.Const && binding.initializer) {
      const value = unwrap(binding.initializer)
      if (inlineFunction(value)) return value
    }
  }

  /** @param {ts.Declaration | undefined} binding */
  function typedPage(binding) {
    if (!binding || !ts.isVariableDeclaration(binding) || !binding.type || !ts.isTypeReferenceNode(binding.type)) return false
    const name = binding.type.typeName
    const root = ts.isQualifiedName(name) ? name.left : name
    if (!ts.isIdentifier(root)) return false
    const origin = importOrigin(declaration(root))
    if (!origin || !['@playwright/test', 'playwright/test', 'playwright', 'playwright-core'].includes(origin.module)) return false
    return ts.isQualifiedName(name) ? origin.name === '*' && name.right.text === 'Page' : origin.name === 'Page'
  }

  /** @param {ts.Expression} expression */
  function globalPromise(expression) {
    return ts.isIdentifier(expression) && expression.text === 'Promise' && !checker.getSymbolAtLocation(expression)
  }

  /** @param {ts.Expression} expression */
  function globalPromiseMethod(expression) {
    const chain = properties(expression)
    if (chain?.members.length === 1 && globalPromise(chain.root)) return chain.members[0]
  }

  /** @param {ts.Expression} expression */
  function nativePromise(expression) {
    // Limit local alias and method chains, including circular const initializers in incomplete sources.
    for (let depth = 0; depth < 16; depth++) {
      const value = unwrap(expression)
      if (ts.isNewExpression(value)) return globalPromise(unwrap(value.expression))
      if (ts.isIdentifier(value)) {
        const binding = declaration(value)
        if (!binding || !ts.isVariableDeclaration(binding) || !(binding.parent.flags & ts.NodeFlags.Const) || !binding.initializer) return false
        expression = binding.initializer
        continue
      }
      if (!ts.isCallExpression(value)) return false
      const factory = globalPromiseMethod(value.expression)
      if (factory) return ['resolve', 'reject', 'all', 'allSettled', 'race', 'any'].includes(factory)
      const method = properties(value.expression)
      if (method?.members.length !== 1 || !['then', 'catch', 'finally'].includes(method.members[0])) return false
      expression = method.root
    }
    return false
  }

  /** @param {ts.Expression} expression */
  function jestPromiseMatcher(expression) {
    const call = unwrap(expression)
    if (!ts.isCallExpression(call)) return false
    const chain = properties(call.expression)
    return !!chain && ts.isCallExpression(chain.root) && api(chain.root.expression)?.join('.') === 'expect' &&
      /^(resolves|rejects)\.(not\.)?[^.]+$/.test(chain.members.join('.'))
  }

  /** @param {ts.CallExpression} call */
  function jestCallbackArguments(call) {
    const chain = properties(call.expression)
    if (!chain) return []
    if (chain.members.length === 1 && chain.members[0] === 'then' && nativePromise(chain.root))
      return call.arguments.slice(0, 2)
    if (!ts.isIdentifier(chain.root) || !call.arguments.length) return []
    const origin = importOrigin(declaration(chain.root))
    if (!origin || origin.typeOnly) return []
    const namespace = origin.name === '*' || (origin.name === 'default' && origin.module === 'react')
    const name = namespace ? chain.members.join('.') : !chain.members.length && origin.name
    if ((name === 'act' && ['react', 'react-dom/test-utils', '@testing-library/react'].includes(origin.module)) ||
        (name === 'waitFor' && ['@testing-library/dom', '@testing-library/react'].includes(origin.module)))
      return call.arguments.slice(0, 1)
    return []
  }

  /** @param {ts.IfStatement} statement */
  function possibleBranches(statement) {
    const condition = unwrap(statement.expression).kind
    if (condition === ts.SyntaxKind.TrueKeyword) return [statement.thenStatement]
    if (condition === ts.SyntaxKind.FalseKeyword) return [statement.elseStatement]
    return [statement.thenStatement, statement.elseStatement]
  }

  /** @param {ts.Expression} expression @returns {boolean} */
  function unconditionalSkip(expression) {
    const call = unwrap(expression)
    if (ts.isBinaryExpression(call))
      return unconditionalSkip(call.left) || (rightOperandRuns(call) === true && unconditionalSkip(call.right))
    if (!ts.isCallExpression(call) || (call.arguments.length && unwrap(call.arguments[0]).kind !== ts.SyntaxKind.TrueKeyword)) return false
    const method = api(call.expression)?.join('.')
    return method === 'test.skip' || method === 'test.fixme'
  }

  /** @param {ts.Statement} statement @param {boolean} inTest @returns {boolean} */
  function endsPath(statement, inTest) {
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement) ||
        ts.isContinueStatement(statement) || ts.isBreakStatement(statement)) return true
    if (ts.isBlock(statement)) return statement.statements.some((child) => endsPath(child, inTest))
    if (ts.isIfStatement(statement)) return possibleBranches(statement).every((branch) => branch && endsPath(branch, inTest))
    return inTest && runner === 'playwright' && ts.isExpressionStatement(statement) && unconditionalSkip(statement.expression)
  }

  /** Return undefined when the left operand can select either path.
   * @param {ts.BinaryExpression} node
   */
  function rightOperandRuns(node) {
    const operator = node.operatorToken.kind
    if (operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken || operator === ts.SyntaxKind.BarBarEqualsToken ||
        operator === ts.SyntaxKind.QuestionQuestionEqualsToken) return
    if (operator !== ts.SyntaxKind.AmpersandAmpersandToken && operator !== ts.SyntaxKind.BarBarToken &&
        operator !== ts.SyntaxKind.QuestionQuestionToken) return true
    const left = unwrap(node.left)
    let value
    if (ts.isStringLiteralLike(left)) value = left.text
    else if (ts.isNumericLiteral(left)) value = Number(left.text)
    else if (left.kind === ts.SyntaxKind.NullKeyword) value = null
    else if (left.kind === ts.SyntaxKind.TrueKeyword) value = true
    else if (left.kind === ts.SyntaxKind.FalseKeyword) value = false
    else return
    if (operator === ts.SyntaxKind.QuestionQuestionToken) return value === null
    return operator === ts.SyntaxKind.AmpersandAmpersandToken ? Boolean(value) : !value
  }

  /** @param {ts.Node} node @param {(child: ts.Node) => void} visit @param {boolean} [inTest] */
  function visitReachableChildren(node, visit, inTest = false) {
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      for (const statement of node.statements) {
        visit(statement)
        if (endsPath(statement, inTest)) break
      }
    } else if (ts.isIfStatement(node)) {
      visit(node.expression)
      for (const branch of possibleBranches(node)) if (branch) visit(branch)
    } else if (ts.isBinaryExpression(node)) {
      visit(node.left)
      if (rightOperandRuns(node) !== false) visit(node.right)
    } else {
      ts.forEachChild(node, visit)
    }
  }

  // Playwright applies test.use to the entire suite, even to tests declared earlier.
  /** @param {ts.Node} body */
  function scopePreservesPage(body) {
    const seen = new Set()
    let standardPage = true
    /** @param {ts.Node} node */
    function visit(node) {
      if (!standardPage || seen.has(node) || ts.isFunctionLike(node) || ts.isClassLike(node)) return
      seen.add(node)
      if (ts.isCallExpression(node)) {
        if (properties(node.expression)?.members.at(-1) === 'use' && api(node.expression)?.join('.') === 'test.use') {
          standardPage = preservesPageFixture(node.arguments[0])
        } else {
          const each = literalForEachCallback(node)
          if (each?.body) visit(each.body)
        }
        return
      }
      visitReachableChildren(node, visit)
    }
    visit(body)
    return standardPage
  }

  /** @param {ts.Node} node @returns {boolean} */
  function canLeaveSuite(node) {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false
    return ts.isReturnStatement(node) || ts.isThrowStatement(node) || !!ts.forEachChild(node, canLeaveSuite)
  }

  // A static annotation applies to every test in this suite if registration reaches it on every path.
  /** @param {ts.Node} node @param {boolean} [skipsAfter] @returns {boolean} */
  function suiteSkipsTests(node, skipsAfter = false) {
    if (ts.isSourceFile(node) || ts.isBlock(node))
      return node.statements.reduceRight((after, statement) => suiteSkipsTests(statement, after), skipsAfter)
    if (ts.isIfStatement(node))
      return possibleBranches(node).every((branch) => branch ? suiteSkipsTests(branch, skipsAfter) : skipsAfter)
    if (ts.isExpressionStatement(node)) return unconditionalSkip(node.expression) || skipsAfter
    return skipsAfter && !canLeaveSuite(node)
  }

  /** @param {TestCallback} fn
   * @param {boolean} standardPage
   */
  function inspectTest(fn, standardPage) {
    if (!fn.body) return
    const fixture = standardPage && fn.parameters[0]?.name
    const page = fixture && ts.isObjectBindingPattern(fixture) && fixture.elements.find(
      (element) => !element.dotDotDotToken && ts.isIdentifier(element.name) && staticName(element.propertyName ?? element.name) === 'page',
    )
    /** @param {ts.Node} node */
    function visit(node) {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return
      if (runner === 'playwright' && ts.isCallExpression(node)) {
        const chain = properties(node.expression)
        if (chain?.members.length === 1 && chain.members[0] === 'waitForTimeout' &&
          ts.isIdentifier(chain.root) && node.arguments.length === 1) {
          const receiver = declaration(chain.root)
          if (receiver && (receiver === page || typedPage(receiver))) {
            const time = unwrap(node.arguments[0])
            const duration = ts.isNumericLiteral(time) && Number.isSafeInteger(Number(time.text))
              ? `${Number(time.text)} ms` : 'a fixed time'
            warnings.push({ kind: 'fixed-browser-wait', level: 'medium', ...location(node),
              message: `This call waits for ${duration}. Wait for the expected state or event unless elapsed time is part of the test.`,
            })
          }
        }
        // Playwright runs a step's callback. Other functions need their own call-site evidence.
        if (chain?.members.at(-1) === 'step' && api(node.expression)?.join('.') === 'test.step') {
          const step = node.arguments[1]
          if (step && inlineFunction(step)) visit(step.body)
        }
      }
      if (runner === 'jest' && ts.isCallExpression(node)) {
        for (const arg of jestCallbackArguments(node)) {
          const fn = callback(arg)
          if (fn && !callbacks.has(fn)) callbacks.set(fn, false)
        }
      }
      // An arrow expression implicitly returns its promise. A bare matcher or void discards it.
      if (runner === 'jest' && (ts.isExpressionStatement(node) || ts.isVoidExpression(node))) {
        const call = unwrap(node.expression)
        if (jestPromiseMatcher(call)) {
          warnings.push({ kind: 'discarded-async-assertion', level: 'high', ...location(call),
            message: 'This code discards the assertion promise. Await or return it so Jest waits for the result.',
          })
        } else if (ts.isCallExpression(call) && globalPromiseMethod(call.expression) === 'all') {
          const values = call.arguments[0] && unwrap(call.arguments[0])
          if (values && ts.isArrayLiteralExpression(values) && values.elements.some(jestPromiseMatcher))
            warnings.push({ kind: 'discarded-async-assertion', level: 'high', ...location(call),
              message: 'This code discards a group of assertion promises. Await or return Promise.all so Jest waits for the results.',
            })
        }
      }
      visitReachableChildren(node, visit, true)
    }
    visit(fn.body)
  }

  /** @param {ts.CallExpression} call */
  function literalForEachCallback(call) {
    const chain = properties(call.expression)
    if (chain?.members.length === 1 && chain.members[0] === 'forEach' && ts.isArrayLiteralExpression(chain.root) &&
      chain.root.elements.some((item) => !ts.isOmittedExpression(item) && !ts.isSpreadElement(item)) && call.arguments[0]) {
      return callback(call.arguments[0])
    }
  }

  /** @param {ts.Expression | undefined} options */
  function hasVitestFocusOption(options) {
    options = options && unwrap(options)
    if (!options || !ts.isObjectLiteralExpression(options)) return false
    // A later spread or computed key can override an earlier literal.
    const last = options.properties.findLast((property) =>
      !property.name || ts.isComputedPropertyName(property.name) || staticName(property.name) === 'only')
    return !!last && ts.isPropertyAssignment(last) && staticName(last.name) === 'only' &&
      unwrap(last.initializer).kind === ts.SyntaxKind.TrueKeyword
  }

  /** @param {ts.Node} body @param {boolean} active @param {boolean} standardPage */
  function registerBody(body, active, standardPage) {
    const visited = !active ? seenBodies.skipped : standardPage ? seenBodies.standardPage : seenBodies.customPage
    if (visited.has(body)) return
    visited.add(body)
    registrations(body, active, standardPage)
  }

  /** @param {ts.Node} body @param {boolean} active @param {boolean} standardPage */
  function registerSuite(body, active, standardPage) {
    if (active && runner === 'playwright') {
      active = !suiteSkipsTests(body)
      standardPage = standardPage && active && scopePreservesPage(body)
    }
    registerBody(body, active, standardPage)
  }

  /** @param {ts.Node} node @param {boolean} active @param {boolean} standardPage */
  function registrations(node, active, standardPage) {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return
    const call = ts.isExpressionStatement(node) ? unwrap(node.expression) : node
    if (!ts.isCallExpression(call)) {
      visitReachableChildren(node, (child) => registrations(child, active, standardPage))
      return
    }
    const iteration = literalForEachCallback(call)
    if (iteration?.body) {
      registerBody(iteration.body, active, standardPage)
      return
    }
    let target = unwrap(call.expression)
    // A table factory returns the function that registers the test.
    if (ts.isCallExpression(target) || ts.isTaggedTemplateExpression(target)) {
      const factory = ts.isCallExpression(target) ? target.expression : target.tag
      const builder = properties(factory)?.members.at(-1)
      if (builder !== 'each' && !(runner === 'vitest' && builder === 'for')) return
      target = factory
    }
    const parts = api(target)
    if (!parts) return
    const path = parts.join('.')
    const suite = rules.suite.test(path)
    const test = rules.test.test(path)
    if (!test && !suite) return
    const fn = call.arguments.map(callback).findLast(Boolean)
    const focused = parts.includes('only') || ['fit', 'fdescribe'].includes(parts[0]) ||
      (runner === 'vitest' && hasVitestFocusOption(call.arguments[1]))
    if (focused && !focusedCalls.has(call) && (call.arguments.length >= 2 || (suite && fn))) {
      focusedCalls.add(call)
      warnings.push({
        kind: 'focused-test', level: 'high', ...location(call),
        message: `This focused ${suite ? 'suite' : 'test'} limits which tests can run. Remove the focus marker and rerun the tests.`,
      })
    }
    if (!fn?.body) return
    if (test && active) {
      // A shared callback can receive the built-in page from some registrations and a custom page from others.
      callbacks.set(fn, callbacks.get(fn) === true || (standardPage && runner === 'playwright' && !!api(target, true)))
    }
    if (suite) {
      const skipped = parts.includes('skip') || parts.includes('fixme')
      registerSuite(fn.body, active && !skipped, standardPage)
    }
  }
  registerSuite(source, true, true)
  for (const [fn, standardPage] of callbacks) inspectTest(fn, standardPage)
  return warnings.sort((a, b) => a.line - b.line || a.column - b.column)
}
