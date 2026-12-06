function clampLevel(value) {
  return Math.max(0, Math.min(5, value))
}

module.exports = { clampLevel }
