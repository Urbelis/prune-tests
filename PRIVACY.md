# Prune Tests privacy policy

## Hosted tools

When you call the hosted scanner, your agent sends the selected file paths and source text to Prune Tests on Vercel. When you call the hosted fault checker, your agent sends the two Jest reports and the assertion details you select. Reports can include absolute paths, error messages, and rendered page content. The hosted pyramid tool receives the scope label and layer counts supplied by the agent. Choose what to share before calling a hosted tool.

The service processes those inputs for the request and returns findings to your agent. Its application code does not store the inputs or results, log request bodies, or use analytics. Vercel handles network traffic and can retain operational records such as request times, routes, IP addresses, and response codes. Your agent provider can retain tool inputs and results under your account or workspace settings. [Vercel privacy policy](https://vercel.com/legal/privacy-policy)

## Local tools

The GitHub plugin and standalone skill can run on your computer. The command-line scanner reads tracked JavaScript and TypeScript files, project configuration, and Git metadata in the repository you choose. It writes a local index that can include file paths, test names, source excerpts, and the Git revision. The report tools read the Jest reports and cut plan you supply. A pyramid snapshot reads the JS or TS paths listed in your manifest, including new files in the working tree.

The local tools return results to your terminal or coding agent. They do not send your inputs to the hosted Prune Tests service. Your agent can include file contents and tool output in its conversation with its provider. Your agent and workspace settings govern that data.

Indexes and reports remain on disk until you delete them or your system clears temporary storage. Delete the index at the path the scanner prints or the path you supplied with `--out`. Installing the plugin or its dependencies can contact the source repository, plugin directory, or package registry. For support, open a public issue with a minimal example and omit private source, reports, and credentials. [Prune Tests support](https://github.com/Urbelis/prune-tests/issues)
