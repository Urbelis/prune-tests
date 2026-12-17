import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const source = /(?:^|\/)spec\/.*\.rb$|_spec\.rb$/
const named = /_spec\.rb$/
const missing = 'Install Ruby 4.0 or later to scan RSpec files.'
export const unreadable = 'Missing or non-regular tracked source'

// The bundled server has no module URL. Its build places the parser beside the entry file.
const directory = () =>
  path.dirname(import.meta.url ? fileURLToPath(import.meta.url) : fs.realpathSync(process.argv[1]))

// Ruby's own parser reads the sources without loading them. It opens only the paths `regular` accepts.
export function rspecSources(root, tracked, regular) {
  const sources = tracked.filter((name) => source.test(name))
  const paths = sources.filter((name) => regular(name))
  const rows = paths.length ? parse(root, paths) : new Map()
  return sources.map((name) => ({
    path: name,
    runner: 'rspec',
    named: named.test(name),
    ...(rows.get(name) ?? { reason: unreadable, errors: [] }),
  }))
}

function parse(root, paths) {
  const run = spawnSync('ruby', ['--disable=gems', 'rspec_cases.rb', root], {
    cwd: directory(),
    // Project settings must not load project code.
    env: { ...process.env, RUBYOPT: '', RUBYLIB: '' },
    input: paths.join('\0'),
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
  })
  let parsed, failure
  if (run.error?.code === 'ENOENT') failure = missing
  else if (run.error || run.status !== 0) {
    const detail = run.error?.message ?? run.stderr.trim().split('\n')[0]
    failure = `Ruby could not read the RSpec files. It needs Ruby 4.0 or later. ${detail}`.trim()
  } else {
    try {
      parsed = new Map(JSON.parse(run.stdout).map((file) => [file.path, file]))
    } catch {
      failure = 'Ruby returned an unreadable result for the RSpec files.'
    }
  }
  return new Map(paths.map((name) => {
    const file = parsed?.get(name)
    return [name, file?.cases ? { cases: file.cases } : { reason: failure ?? 'Parse error', errors: file?.errors ?? [] }]
  }))
}
