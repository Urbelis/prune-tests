import ts from 'typescript'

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

export { identifier, tag, line, normalize, jsxTag, literal, walk, unwrap, attr, textAttr, attributeNames, element, unknown, contents, enclosingFunction, selectorInfo, matches }
