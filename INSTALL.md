# Install Prune Tests for your agent

Install for the agent running this request, in the scope the user chose. In Claude Code (`CLAUDECODE=1` in its shell), clone a project install into `.claude/skills/prune-tests`.

| Harness | Personal skills | Project skills |
| --- | --- | --- |
| Claude Code | `~/.claude/skills/` | `.claude/skills/` |
| Codex | `~/.agents/skills/` | `.agents/skills/` |
| Other agents that support `SKILL.md` | Use the harness’s skills directory | Use its project skills directory, if supported |

1. Use the harness’s skill installer to install the **root** of `https://github.com/Urbelis/prune-tests` as `prune-tests`. You can also clone the repository into a new `prune-tests` folder in the chosen skills directory. The installed folder must contain `SKILL.md`, `package.json`, `package-lock.json`, `scripts/`, `agents/`, and `assets/`.
2. From the installed folder, run the commands below. The scanner needs Git, Node.js 20 or later, and npm. The Jest report tools use Python 3. Scanning RSpec files needs Ruby 4.0 or later, which is optional.
3. Confirm that the scanner prints its commands. Report the installed path. If the harness caches its skills, reload it to discover `prune-tests`.

```sh
npm ci --omit=dev --ignore-scripts
node scripts/scan.mjs --help
```
