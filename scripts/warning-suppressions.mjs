import ts from 'typescript'

/** @template {{ kind: string, line: number }} T
 * @param {ts.SourceFile} source
 * @param {T[]} warnings
 * @returns {T[]}
 */
export function unsuppressedWarnings(source, warnings) {
  if (!warnings.length || !source.text.includes('prune-tests-ignore-next-line')) return warnings

  const suppressions = new Map()
  const visited = new Set()
  /** @param {ts.Node} node */
  function visit(node) {
    if (!visited.has(node.pos)) {
      visited.add(node.pos)
      for (const comment of ts.getLeadingCommentRanges(source.text, node.pos) ?? []) {
        const text = source.text.slice(comment.pos, comment.end)
        const match = /^\/\/\s*prune-tests-ignore-next-line\s+([\w-]+)\s+--\s+(\S.*)$/.exec(text)
        if (match) {
          const { line } = source.getLineAndCharacterOfPosition(comment.pos)
          suppressions.set(line + 2, match[1])
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return warnings.filter(({ line, kind }) => suppressions.get(line) !== kind)
}
