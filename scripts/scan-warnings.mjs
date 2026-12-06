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
    test: /^test(\.(only|beforeEach|afterEach|beforeAll|afterAll))?$/,
    suite: /^test\.describe(\.(parallel|serial))?(\.only)?$/,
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
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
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
export function preservesPageFixture(options) {
  return !!options && ts.isObjectLiteralExpression(options) && options.properties.every((property) => {
    const name = property.name && staticName(property.name)
    return name !== undefined && name !== 'page'
  })
}

/** Return source-based findings with one-based locations.
 * @param {import('typescript').SourceFile} source
 * @param {string} runner
 * @param {(moduleSpecifier: string, importedName: string, requireStandardPage: boolean) => boolean} [isFixtureTest]
 * @returns {TestWarning[]}
 */
export function testWarnings(source, runner, isFixtureTest = () => false) {
  if (runner !== 'jest' && runner !== 'playwright' && runner !== 'vitest') return []
  if (!/only|fit|fdescribe|resolves|rejects|waitForTimeout/.test(source.text)) return []
  const checker = localSymbols(source)
  const rules = runners[runner]
  /** @type {TestWarning[]} */
  const warnings = []
  const seenSuites = new Set()
  /** @type {Map<TestCallback, boolean>} */
  const callbacks = new Map()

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
    if (!chain || !ts.isIdentifier(chain.root)) return
    const { root, members } = chain
    const symbol = checker.getSymbolAtLocation(root)
    if (!symbol) return runner !== 'playwright' ? [root.text, ...members] : undefined
    const binding = symbol.declarations?.length === 1 && symbol.declarations[0]
    if (!binding) return
    const origin = importOrigin(binding)
    if (origin) {
      if (origin.typeOnly) return
      const official = rules.modules.includes(origin.module)
      if (origin.name === '*') return official ? members : undefined
      if (!official) return runner === 'playwright' && isFixtureTest(origin.module, origin.name, requireStandardPage) ? ['test', ...members] : undefined
      if (origin.name === 'default') return runner === 'playwright' ? ['test', ...members] : undefined
      return [origin.name, ...members]
    }
    if (runner === 'playwright' && ts.isVariableDeclaration(binding) && binding.parent.flags & ts.NodeFlags.Const) {
      const init = binding.initializer && unwrap(binding.initializer)
      if (!init || !ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression) ||
        init.expression.name.text !== 'extend' || init.arguments.length !== 1 || (requireStandardPage && !preservesPageFixture(init.arguments[0]))) return
      if (seen.has(binding) || seen.size >= 16) return
      seen.add(binding)
      if (api(init.expression.expression, requireStandardPage, seen)?.join('.') === 'test') return ['test', ...members]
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
      rules.modules.includes(initializer.arguments[0].text)) return [name, ...members]
  }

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
  function reactAct(expression) {
    const chain = properties(expression)
    if (!chain || !ts.isIdentifier(chain.root)) return false
    const origin = importOrigin(declaration(chain.root))
    if (!origin || origin.typeOnly || !['react', 'react-dom/test-utils', '@testing-library/react'].includes(origin.module)) return false
    if (!chain.members.length) return origin.name === 'act'
    return chain.members.length === 1 && chain.members[0] === 'act' &&
      (origin.name === '*' || (origin.name === 'default' && origin.module === 'react'))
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
      if (runner === 'jest' && ts.isCallExpression(node) && node.arguments.length === 1 && reactAct(node.expression)) {
        const actCallback = callback(node.arguments[0])
        if (actCallback && !callbacks.has(actCallback)) callbacks.set(actCallback, false)
      }
      // An arrow expression implicitly returns its promise. A bare matcher or void discards it.
      if (runner === 'jest' && (ts.isExpressionStatement(node) || ts.isVoidExpression(node))) {
        const call = unwrap(node.expression)
        const chain = ts.isCallExpression(call) && properties(call.expression)
        if (chain && ts.isCallExpression(chain.root) && api(chain.root.expression)?.join('.') === 'expect' &&
          /^(resolves|rejects)\.(not\.)?[^.]+$/.test(chain.members.join('.'))) {
          warnings.push({ kind: 'discarded-async-assertion', level: 'high', ...location(call),
            message: 'This code discards the assertion promise. Await or return it so Jest waits for the result.',
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(fn.body)
  }

  /** @param {ts.Node} node */
  function registrations(node) {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return
    const call = ts.isExpressionStatement(node) ? unwrap(node.expression) : node
    if (!ts.isCallExpression(call)) {
      ts.forEachChild(node, registrations)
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
    if (parts.includes('only') || ['fit', 'fdescribe'].includes(parts[0])) {
      if (call.arguments.length >= 2 || (suite && fn)) warnings.push({
        kind: 'focused-test', level: 'high', ...location(call),
        message: `This focused ${suite ? 'suite' : 'test'} limits which tests can run. Remove the focus marker and rerun the tests.`,
      })
    }
    if (!fn?.body) return
    if (test) {
      // A shared callback can receive the built-in page from some registrations and a custom page from others.
      callbacks.set(fn, callbacks.get(fn) === true || (runner === 'playwright' && !!api(target, true)))
    }
    if (suite && !seenSuites.has(fn)) {
      seenSuites.add(fn)
      registrations(fn.body)
    }
  }
  registrations(source)
  for (const [fn, standardPage] of callbacks) inspectTest(fn, standardPage)
  return warnings.sort((a, b) => a.line - b.line || a.column - b.column)
}
