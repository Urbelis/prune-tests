# Prune Tests privacy policy

Prune Tests runs its scanner and Jest report tools on your computer. The scanner reads tracked JavaScript and TypeScript files, project configuration such as package manifests and TypeScript settings, and Git metadata in the repository you choose. It writes a local index that can include file paths, test names, source excerpts, and the Git revision. The report tools read the Jest reports and cut plan you supply.

The tools send their results to your terminal or coding agent. They have no analytics, accounts, or service that receives your repository or reports. Your agent can include file contents and tool output in its conversation with its provider. Your agent and workspace settings govern that data.

Indexes and reports remain on disk until you delete them or your system clears temporary storage. Delete the index at the path the scanner prints or the path you supplied with `--out`. Installing the plugin or its dependencies can contact the source repository, plugin directory, or package registry. For support, open a public issue with a minimal example and omit private source, reports, and credentials. [Prune Tests support](https://github.com/Urbelis/prune-tests/issues)
