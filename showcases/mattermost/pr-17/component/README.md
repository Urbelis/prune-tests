# Mattermost account access component tests

Five Jest tests render the Mattermost 11.1.1 login form, password field, and password reset form in jsdom. They use Mattermost’s English translations, React inputs, and error messages. The login form receives signed-out Redux state. The reset action is a test double that records calls. The tests omit styles, decorative icons, and unrelated application services.

Run these commands from this directory. The first run downloads the lockfile dependencies and the [pinned Mattermost source](https://github.com/mattermost/mattermost/tree/317025c411ec8c34381fdd4f137a17c63895a4f2/webapp/channels/src). The tests use Node.js, npm, and Python 3.

```sh
npm ci
npm test
```

To replay the six faults, install the `patch` command and run the following command. The script applies each patch to a temporary copy. It compares every restored file with its original SHA-256 hash. It saves the native Jest reports in `results/`.

```sh
npm run prove -- --checker ../../../../scripts/check_fault.py
```

The optional `--checker` argument points to Prune Tests’ fault verifier. It checks the failed assertion, its source line, and the same test’s restored result. Without this argument, the script still runs each fault and compares the case results and error messages.

The fault patches change small excerpts from Mattermost Channels. Copyright Mattermost, Inc. [Upstream source and license](https://github.com/mattermost/mattermost/tree/317025c411ec8c34381fdd4f137a17c63895a4f2/webapp/channels) · [License copy](faults/MATTERMOST-LICENSE.txt)
