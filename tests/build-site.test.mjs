import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const start = '<!-- leaderboard:start -->'
const end = '<!-- leaderboard:end -->'
const counter = '<span id="pruned-count">0</span>'
const evidence = 'https://github.com/Urbelis/prune-tests/tree/main/showcases/'

function builder(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'prune-site-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  mkdirSync(path.join(root, 'public'))
  for (const name of ['PRIVACY.md', 'TERMS.md']) {
    copyFileSync(new URL('../' + name, import.meta.url), path.join(root, name))
  }
  const homepage = path.join(root, 'public/index.html')
  const script = fileURLToPath(new URL('../scripts/site/build.py', import.meta.url))
  return (input) => {
    writeFileSync(homepage, input)
    execFileSync('python3', [script], { cwd: root, stdio: 'pipe' })
    return readFileSync(homepage, 'utf8')
  }
}

function page(articles) {
  return `${counter}<section id="showcase">${start}stale rows${end}${articles}</section><article data-pruned="100">Archive</article>`
}

function article(id, name, cuts) {
  return `<article id="${id}" data-pruned="${cuts}" data-project="${name}"><a href="${evidence}${id}">Read the case</a></article>`
}

function scoreboard(html) {
  const from = html.indexOf(start)
  const to = html.indexOf(end)
  assert.ok(from >= 0 && to > from, 'The built page needs the leaderboard markers in order.')
  return html.slice(from + start.length, to)
}

function rankedRows(html) {
  return Array.from(scoreboard(html).matchAll(/<details\b([^>]*)>([\s\S]*?)<\/details>/g), ([, attributes, body]) => {
    assert.match(attributes, /\bname="ranked-projects"/)
    assert.match(attributes, /\bclass="[^"]*\blb-entry\b[^"]*"/)
    const summary = body.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1]
    assert.ok(summary, 'Each project needs a native summary that works without JavaScript.')
    const project = summary.match(/<span class="lb-project">([^<]+)/)?.[1]
    const count = summary.match(/<b>(\d+)<\/b>/)?.[1]
    assert.ok(project && count, 'Show a visible project name and count in each summary.')
    const rate = summary.match(/<span class="lb-rate">([\d.]+%|–)/)?.[1]
    const visibleText = summary.replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' ')
    assert.equal(visibleText, [project, count, rate].join(' '), 'Keep each row to its three column values.')
    return [project, Number(count)]
  })
}

test('the homepage and README share the same first-scan prompt', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const prompt = html.match(/<code id="install-prompt">([\s\S]+?)<\/code>/)?.[1]
  assert.ok(prompt)
  assert.match(prompt.split('\n')[0], /scan this repo/i, 'The one-line preview should tell readers what runs.')
  assert.ok(readme.includes(['```text', prompt, '```'].join('\n')), 'Keep both onboarding prompts in sync.')
})

test('the homepage offers a large image card before JavaScript runs', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const head = html.split('</head>')[0]
  const meta = Object.fromEntries([...head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]+)"/g)]
    .map(([, key, value]) => [key, value]))
  assert.equal(meta['twitter:card'], 'summary_large_image')
  assert.equal(meta['twitter:image'], meta['og:image'])
  const image = new URL(meta['og:image'])
  assert.equal(image.origin, 'https://prunetests.com')
  const png = readFileSync(new URL('../public' + image.pathname, import.meta.url))
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), Number(meta['og:image:width']))
  assert.equal(png.readUInt32BE(20), Number(meta['og:image:height']))
  assert.ok(meta['og:image:alt'])
  assert.equal(meta['twitter:image:alt'], meta['og:image:alt'])
})

test('the landing page shows both test mixes before the animation loads', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const figure = html.match(/<figure\b[^>]*id="test-mix"[^>]*>([\s\S]*?)<\/figure>/)?.[1]
  assert.ok(figure)
  assert.doesNotMatch(figure, /<figcaption\b/)
  const playback = figure.match(/<button\b[^>]*class="mix-playback"[^>]*>/)?.[0]
  assert.ok(playback && playback.includes('aria-label="Pause animation"'))
  assert.match(playback, /\bhidden\b/, 'Show the playback control only when the animation can run.')
  assert.match(figure, /<table\b[^>]*aria-label="Tests by level before and after"/)
  const headers = [...figure.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map(match => match[1])
  assert.deepEqual(headers, ['Test level', 'Before', 'After'])
  const levels = [...figure.matchAll(/<th scope="row">([^<]+)<\/th>\s*<td>(\d+)<\/td>\s*<td>(\d+)<\/td>/g)]
  assert.deepEqual(levels.map(([, label, before, after]) => [label, Number(before), Number(after)]), [
    ['End-to-end', 24, 4], ['Integration', 8, 19], ['Unit', 12, 23],
  ])
})

test('the checked-in homepage contains its ranking, count, and evidence links before JavaScript runs', (t) => {
  const source = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const output = builder(t)(source)
  assert.equal(output, source, 'Run python3 scripts/site/build.py and commit the generated homepage.')
  const articles = [...source.matchAll(/<article\b[^>]*>/g)].map(([tag]) => {
    const attributes = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]))
    return { ...attributes, count: Number(attributes['data-pruned']) }
  }).filter((item) => item.count > 0)
  const total = articles.reduce((sum, item) => sum + item.count, 0)
  assert.ok(total >= 469)
  assert.ok(output.includes(`<span id="pruned-count">${total}</span>`))
  const expected = articles.filter((item) => item.count >= 3)
    .map((item) => [item['data-project'], item.count])
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'en'))
  assert.deepEqual(rankedRows(output), expected)
  const belowRows = scoreboard(output).split('</details>').at(-1).replace(/<[^>]+>/g, '').trim()
  assert.equal(belowRows, '', 'Keep explanatory footnotes out of the populated chart.')
  for (const [id, name, count] of [
    ['vinted', 'Vinted', 406], ['swagger-ui', 'Swagger UI', 28],
    ['fastify', 'Fastify', 8], ['joi', 'Joi', 7], ['recharts', 'Recharts', 5],
    ['webpack-cli', 'webpack CLI', 5], ['ramda', 'Ramda', 4],
  ]) {
    assert.ok(expected.some(([project, cuts]) => project === name && cuts === count))
    assert.ok(scoreboard(output).includes(`href="${evidence}${id}"`))
  }
  assert.ok(!expected.some(([project]) => project === 'Sass Loader'))
  assert.match(output, /<section id="sass-loader"[^>]*>[\s\S]*?URL coverage restored/)
})

test('Vinted and Swagger UI use the same test-count pyramids, including partial tiles', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  for (const [id, before, cuts, unit] of [['vinted', 4595, 406, 25], ['swagger-ui', 96, 28, 1]]) {
    const card = scoreboard(html).split(`id="score-${id}"`)[1].split('</aside>')[0]
    const columns = [...card.matchAll(/class="pyr-stack"[^>]*>([\s\S]*?)class="pyr-caption"><span>(Before|After)<\/span><b>([\d,]+)<\/b>/g)]
    const amounts = columns.map(([, stack, label, caption]) => {
      let total = 0
      let removed = 0
      for (const [tile] of stack.matchAll(/<i\b[^>]*>/g)) {
        const hidden = Number(tile.match(/inset\(0 ([\d.]+)%/)?.[1] ?? 0)
        const tests = (100 - hidden) * unit / 100
        total += tests
        if (tile.includes('class="pyr-cut"')) removed += tests
      }
      return [label, caption, total, removed]
    })
    assert.deepEqual(amounts, [
      ['Before', before.toLocaleString('en-US'), before, cuts],
      ['After', (before - cuts).toLocaleString('en-US'), before - cuts, 0],
    ])
  }
  const vinted = scoreboard(html).split('id="score-vinted"')[1].split('</aside>')[0]
  assert.match(vinted, /25 tests per full tile/)
  assert.match(vinted, /Registered tests in files with cuts/)
  assert.match(vinted, /2\.98% less time<\/strong> for the full Jest suite/)
  assert.match(vinted, /Two local Playwright replays took 3\.49% and 18\.64% less time/)
})

test('each pyramid has one tile per passing test and highlights only the cuts', (t) => {
  const build = builder(t)
  for (const [before, cuts] of [[96, 28], [120, 24], [105, 5], [6, 6]]) {
    const example = article('example', 'Example', cuts).replace('<article ', `<article data-before="${before}" `)
    const board = scoreboard(build(page(example)))
    const columns = [...board.matchAll(/<div class="pyr-stack"[^>]*>([\s\S]*?)<div class="pyr-caption"><span>(Before|After)<\/span><b>(\d+)<\/b>/g)]
    assert.deepEqual(columns.map(([, stack, label, count]) => ({
      label,
      count: Number(count),
      tiles: [...stack.matchAll(/<i\b/g)].length,
      pruned: [...stack.matchAll(/class="pyr-cut"/g)].length,
    })), [
      { label: 'Before', count: before, tiles: before, pruned: cuts },
      { label: 'After', count: before - cuts, tiles: before - cuts, pruned: 0 },
    ])
  }
})

test('three cuts qualify, ties sort by name, and smaller cases still increase the total', (t) => {
  const build = builder(t)
  const articles = [article('zebra', 'Zebra', 3), article('small', 'Small', 2), article('large', 'Large', 5), article('ant', 'Ant', 3)].join('')
  const output = build(page(articles))
  assert.deepEqual(rankedRows(output), [['Large', 5], ['Ant', 3], ['Zebra', 3]])
  assert.ok(scoreboard(output).includes('aria-label="Large, 5 tests pruned, no paired timing"'))
  assert.match(output, /id="pruned-count">13<\/span>/)
  assert.doesNotMatch(output, /stale rows/)
  assert.equal(build(output), output)
  const withOneMore = build(page(articles + article('new', 'New', 1)))
  assert.deepEqual(rankedRows(withOneMore), rankedRows(output))
  assert.match(withOneMore, /id="pruned-count">14<\/span>/)
})

test('a showcase with no qualifying project keeps its counter and explains the empty ranking', (t) => {
  const build = builder(t)
  const output = build(page('<article id="small" data-pruned="2"></article>'))
  assert.match(output, /id="pruned-count">2<\/span>/)
  assert.deepEqual(rankedRows(output), [])
  const text = scoreboard(output).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  assert.match(text, /\b(?:no|0) (?:ranked )?projects?\b/i)
  assert.match(text, /\b(?:3|three)[ -]tests?\b/i)
  assert.equal(build(output), output)
})

test('the builder rejects invalid case data and misplaced or incomplete leaderboard markers', (t) => {
  const build = builder(t)
  const valid = article('one', 'One', 3)
  for (const [reason, source] of [
    ['duplicate case ID', page(valid + valid)],
    ['missing case ID', page(valid.replace('id="one"', ''))],
    ['fractional count', page(valid.replace('data-pruned="3"', 'data-pruned="1.5"'))],
    ['missing count', page(valid.replace('data-pruned="3"', ''))],
    ['missing project name', page(valid.replace('data-project="One"', ''))],
    ['missing evidence', page(valid.replace(/<a\b[^>]*>.*?<\/a>/, ''))],
    ['unrelated evidence', page(valid.replace(evidence, 'https://example.com/'))],
    ['missing end marker', page(valid).replace(end, '')],
    ['duplicate markers', page(valid).replace(end, end + start + end)],
    ['markers outside the showcase', `${counter}${start}${end}<section id="showcase">${valid}</section>`],
    ['markers crossing the showcase boundary', `${counter}<section id="showcase">${valid}${start}</section>${end}`],
  ]) {
    assert.throws(() => build(source), Error, reason)
  }
})
