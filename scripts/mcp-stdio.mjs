import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { scanTests, verifyFault, toolDefinitions, ToolInputError } from './mcp-handlers.mjs'
import { createToolServer } from './mcp-server.mjs'

const server = createToolServer({
  toolDefinitions, scanTests, verifyFault, ToolInputError,
  allowLocalPaths: true,
  pythonDir: dirname(realpathSync(process.argv[1])),
})
server.connect(new StdioServerTransport()).catch(() => {
  process.stderr.write('Prune Tests could not start its MCP server.\n')
  process.exitCode = 1
})
