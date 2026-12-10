import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('the static homepage tally matches its published cases and grows with new ones', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'prune-site-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  mkdirSync(path.join(root, 'public'))
  for (const name of ['PRIVACY.md', 'TERMS.md']) {
    copyFileSync(new URL('../' + name, import.meta.url), path.join(root, name))
  }
  const homepage = path.join(root, 'public/index.html')
  const source = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const build = () => execFileSync('python3', [fileURLToPath(new URL('../scripts/site/build.py', import.meta.url))], {
    cwd: root, stdio: 'pipe',
  })

  writeFileSync(homepage, source)
  build()
  assert.equal(readFileSync(homepage, 'utf8'), source, 'Run python3 scripts/site/build.py and commit the updated total.')

  const sample = (cases) => `<a href="#showcase"><span id="pruned-count">1</span></a><article>News</article><section id="showcase">${cases}</section><article data-pruned="100">Archive</article>`
  const first = '<article id="first" data-pruned="1"></article>'
  const second = '<article class="card" data-pruned="2" id="second"></article>'
  writeFileSync(homepage, sample(first + second))
  build()
  assert.match(readFileSync(homepage, 'utf8'), /id="pruned-count">3<\/span>/)
  for (const invalid of [first + first, '<article id="first" data-pruned="1.5"></article>', '<article id="first"></article>']) {
    writeFileSync(homepage, sample(invalid))
    assert.throws(build, /unique ID|data-pruned/)
  }
})
