import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { reviewStryker, scanTests, verifyFault, toolDefinitions, ToolInputError } from './mcp-handlers.mjs'
import { createToolServer } from './mcp-server.mjs'
import { runScanner } from './scan.mjs'

if (process.argv[2] === 'scan') {
  try {
    runScanner(process.argv.slice(3))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
} else {
  const server = createToolServer({
    toolDefinitions, scanTests, verifyFault, reviewStryker, ToolInputError,
    allowLocalPaths: true,
    pythonDir: dirname(realpathSync(process.argv[1])),
  })
  server.connect(new StdioServerTransport()).catch(() => {
    process.stderr.write('Prune Tests could not start its MCP server.\n')
    process.exitCode = 1
  })
}
