import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js'

export function createToolServer({
  toolDefinitions, scanTests, verifyFault, reviewStryker, ToolInputError, allowLocalPaths = false, pythonDir,
}) {
  const handlers = new Map([
    ['scan_tests', scanTests],
    ['verify_fault', verifyFault],
    ['review_stryker', reviewStryker],
  ])
  const server = new Server({ name: 'prune-tests', version: '0.4.1' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolDefinitions }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const handler = handlers.get(params.name)
    if (!handler) throw new McpError(ErrorCode.InvalidParams, 'Unknown Prune Tests tool.')
    try {
      const result = await handler(params.arguments ?? {}, { allowLocalPaths, pythonDir })
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] }
    } catch (error) {
      const text = error instanceof ToolInputError ? error.message : 'Prune Tests could not complete this request.'
      return { isError: true, content: [{ type: 'text', text }] }
    }
  })
  return server
}
