(() => {
  const stage = document.querySelector('#test-mix .mix-stage')
  if (!stage) return

  const svg = stage.querySelector('svg')
  const trays = svg.querySelector('.mix-trays')
  const tiles = svg.querySelector('.mix-tiles')
  const colors = ['#efa68c', '#ecc86d', '#a2c6b5']
  const beforeColumns = [6, 4, 4]
  const afterColumns = [2, 5, 5]

  function add(tag, parent, attributes = {}) {
    const element = document.createElementNS(svg.namespaceURI, tag)
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    parent.append(element)
    return element
  }

  // Project equal grid cells onto the top face of each tray.
  function point(u, v, level) {
    return [155 + (u - v) * 22, 59 + 109 * level + (u + v) * 9]
  }

  function layout(count, columns, level) {
    const rows = Math.ceil(count / columns)
    const cells = Array.from({length: count}, (_, i) => {
      const col = i % columns - (columns - 1) / 2
      const row = Math.floor(i / columns) - (rows - 1) / 2
      return {xy: point(col, row, level), radius: col * col + row * row, level}
    })
    cells.sort((a, b) => a.radius - b.radius)
    return {columns, rows, cells}
  }

  const layers = Array.from(stage.querySelectorAll('tbody tr'), (row, level) => {
    const [before, after] = Array.from(row.querySelectorAll('td'), cell => Number(cell.textContent))
    const group = add('g', trays, {color: colors[level]})
    return {
      before: layout(before, beforeColumns[level], level),
      after: layout(after, afterColumns[level], level),
      left: add('polygon', group, {fill: 'color-mix(in srgb, currentColor 77%, #345140)'}),
      right: add('polygon', group, {fill: 'color-mix(in srgb, currentColor 58%, #345140)'}),
      surface: add('polygon', group, {fill: 'color-mix(in srgb, currentColor 67%, #faf6df)'}),
    }
  })

  const moves = []
  const surplus = []
  const openings = []
  for (const layer of layers) {
    const kept = Math.min(layer.before.cells.length, layer.after.cells.length)
    for (let i = 0; i < kept; i++) moves.push([layer.before.cells[i], layer.after.cells[i]])
    surplus.push(...layer.before.cells.slice(kept))
    openings.push(layer.after.cells.slice(kept))
  }

  // Alternate destination trays as tests descend. New tests fill the last openings.
  for (let i = 0; openings.some(cells => i < cells.length); i++) {
    for (const cells of openings) {
      if (cells[i]) moves.push([surplus.shift(), cells[i]])
    }
  }

  const clamp = n => Math.min(1, Math.max(0, n))
  const smooth = n => n * n * (3 - 2 * n)
  const mix = (from, to, p) => from + (to - from) * p
  const items = moves.map(([source, target], index) => {
    const moving = source && source.level !== target.level
    const delay = !source ? .77 : moving ? .1 + (index % 10) * .039 : 0
    return {source, target, delay, duration: !source ? .23 : moving ? .49 : .65,
      node: add('use', tiles, {href: '#mix-tile'})}
  })

  function render(time) {
    const trayProgress = smooth(clamp(time / .84))
    layers.forEach((layer, level) => {
      const u = mix(layer.before.columns, layer.after.columns, trayProgress) / 2 + .24
      const v = mix(layer.before.rows, layer.after.rows, trayProgress) / 2 + .24
      const top = point(-u, -v, level)
      const right = point(u, -v, level)
      const bottom = point(u, v, level)
      const left = point(-u, v, level)
      const lower = ([x, y]) => [x, y + 7]
      layer.left.setAttribute('points', [left, bottom, lower(bottom), lower(left)].join(' '))
      layer.right.setAttribute('points', [bottom, right, lower(right), lower(bottom)].join(' '))
      layer.surface.setAttribute('points', [top, right, bottom, left].join(' '))
    })
    for (const {source, target, delay, duration, node} of items) {
      const p = smooth(clamp((time - delay) / duration))
      const start = source || target
      const lift = start.level === target.level ? 0 : Math.sin(Math.PI * p)
      const x = mix(start.xy[0], target.xy[0], p) + (target.xy[0] < 155 ? -16 : 16) * lift
      const y = mix(start.xy[1], target.xy[1], p) - 4 - 20 * lift
      node.setAttribute('transform', `translate(${x} ${y}) scale(${source ? 1 : p})`)
      node.setAttribute('color', start.level === target.level || p === 1 ? colors[target.level]
        : `color-mix(in srgb, ${colors[start.level]} ${(1 - p) * 100}%, ${colors[target.level]})`)
    }
    stage.dataset.pose = time === 0 ? 'before' : time === 1 ? 'after' : 'moving'
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let frame
  function settle() {
    cancelAnimationFrame(frame)
    render(1)
  }

  stage.classList.add('is-drawn')
  render(reduced.matches ? 1 : 0)
  if (reduced.matches) return

  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return
    observer.disconnect()
    const start = performance.now() + 1000
    function tick(now) {
      const time = clamp((now - start) / 2900)
      if (time > 0) render(time)
      if (time < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }, {threshold: .4})
  observer.observe(stage)
  reduced.addEventListener('change', event => {
    if (event.matches) {
      observer.disconnect()
      settle()
    }
  })
})()
