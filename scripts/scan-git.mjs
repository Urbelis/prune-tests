// @ts-check
import { execFileSync } from 'node:child_process'

/** @param {string} repo @param {...string} args */
export function git(repo, ...args) {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  })
}
