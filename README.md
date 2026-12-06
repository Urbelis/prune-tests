# Prune tests

Install the skill from a clone of this repository.

```sh
skill_dir="${CODEX_HOME:-$HOME/.codex}/skills/prune-tests"
mkdir -p "$skill_dir/scripts"
cp SKILL.md "$skill_dir/"
cp scripts/check_cuts.py scripts/check_fault.py "$skill_dir/scripts/"
```

Open a new chat and ask `$prune-tests` to review a suite.

Both commands use Python 3 and Jest reports saved with `jest --json --outputFile=<file>`. Run them from the reported checkout or pass the checkout roots listed in their help.

```sh
python3 scripts/check_cuts.py --before before.json --after after.json --plan cuts.json
python3 scripts/check_fault.py --help
```

`check_cuts.py --help` includes a cut plan. `check_fault.py` checks whether a named survivor failed at the expected assertion under a deliberate fault.

Run the three examples with `python3 tests/test_pruning_examples.py -v`. They compare the faults each proposed suite catches. [Executable examples](tests/test_pruning_examples.py)
