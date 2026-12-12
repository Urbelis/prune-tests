import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { renderPyramid } from './pyramid.mjs'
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
    ['render_pyramid', args => {
      try {
        if (typeof args.scope !== 'string' || args.scope.length > 512 ||
            Object.keys(args).some(key => !['scope', 'before', 'after'].includes(key)))
          throw new Error('Provide a scope of up to 512 characters and two count objects, before and after.')
        return { pyramid: renderPyramid(args) }
      } catch (error) {
        throw new ToolInputError(error.message)
      }
    }],
  ])
  const server = new Server({ name: 'prune-tests', version: '0.6.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolDefinitions }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const handler = handlers.get(params.name)
    if (!handler) throw new McpError(ErrorCode.InvalidParams, 'Unknown Prune Tests tool.')
    try {
      const result = await handler(params.arguments ?? {}, { allowLocalPaths, pythonDir })
      return { structuredContent: result, content: [{ type: 'text', text: result.pyramid ?? JSON.stringify(result) }] }
    } catch (error) {
      const text = error instanceof ToolInputError ? error.message : 'Prune Tests could not complete this request.'
      return { isError: true, content: [{ type: 'text', text }] }
    }
  })
  return server
}
