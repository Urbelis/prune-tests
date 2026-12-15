import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = path.join(root, '.agents/plugin/server')
const check = process.argv.includes('--check')

async function include(name, contents) {
  const dest = path.join(output, name)
  if (check) {
    if (!Buffer.from(contents).equals(await readFile(dest))) {
      throw new Error(`Rebuild ${name} with npm run build:mcp.`)
    }
  } else {
    await writeFile(dest, contents)
  }
}

const bundle = await build({
  absWorkingDir: root,
  entryPoints: ['scripts/mcp-stdio.mjs'],
  outfile: 'index.cjs',
  bundle: true,
  minify: true,
  legalComments: 'eof',
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  // The scanner CLI starts only when its own ES module is the entry point.
  define: { 'import.meta.url': 'undefined' },
  metafile: true,
  write: false,
})

const packages = new Set()
for (const [file, info] of Object.entries(bundle.metafile.outputs['index.cjs'].inputs)) {
  const match = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)
  if (match && info.bytesInOutput) packages.add(match[1])
}
const notices = []
for (const directory of [...packages].sort()) {
  const dir = path.join(root, directory)
  const {name, version} = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
  const files = (await readdir(dir)).filter(f => /^(?:licen[cs]e|(?:thirdparty)?notice)(?:[.\s_-]|text|$)/i.test(f)).sort()
  if (!files.length) throw new Error(`Missing license or notice for ${name}.`)
  for (const file of files) {
    notices.push(`${name}@${version} · ${file}\n\n${(await readFile(path.join(dir, file), 'utf8')).trimEnd()}\n`)
  }
}

if (!check) await mkdir(output, { recursive: true })
await include('index.cjs', bundle.outputFiles[0].contents)
await include('THIRD-PARTY-NOTICES.txt', notices.join('\n'))
for (const name of ['check_cuts.py', 'check_fault.py', 'mcp_fault.py', 'rspec_cases.rb']) {
  await include(name, await readFile(path.join(root, 'scripts', name)))
}
