import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createToolServer } from '../scripts/mcp-server.mjs'
import { callScan, hostedToolDefinitions, reviewStryker, ToolInputError } from '../scripts/mcp-handlers.mjs'

const requestLimit = 4 * 1024 * 1024

async function verifyFault(args) {
  // Only Vercel supplies this hostname. User inputs never select the recipient.
  const host = process.env.VERCEL_ENV === 'production'
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL
    : process.env.VERCEL_URL
  if (!host) throw new Error('Missing deployment hostname.')
  const response = await fetch(`https://${host}/api/fault`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
    redirect: 'error',
    signal: AbortSignal.timeout(14000),
  })
  if (response.status === 400 || response.status === 413) {
    throw new ToolInputError('Supply two native Jest report strings and the expected assertion within the input limits.')
  }
  if (!response.ok) throw new Error('The fault checker could not complete this request.')
  return response.json()
}

function replyError(res, status, code, message) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }))
}

export default async function handleMcp(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const allowedOrigins = ['https://chatgpt.com', 'https://platform.openai.com',
    ...[process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL].filter(Boolean).map(host => `https://${host}`)]
  if (req.headers.origin && !allowedOrigins.includes(req.headers.origin)) {
    return replyError(res, 403, -32000, 'This origin cannot call Prune Tests.')
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return replyError(res, 405, -32000, 'Send MCP requests with POST.')
  }
  if (Number(req.headers['content-length']) > requestLimit) {
    return replyError(res, 413, -32600, 'The request exceeds 4 MiB.')
  }
  let body
  try {
    // Vercel parses JSON for Node functions. Measure chunked requests as well.
    body = req.body
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
    if (Buffer.byteLength(raw) > requestLimit) return replyError(res, 413, -32600, 'The request exceeds 4 MiB.')
    if (typeof body === 'string') body = JSON.parse(body)
  } catch {
    return replyError(res, 400, -32700, 'Send a JSON request.')
  }

  const server = createToolServer({
    toolDefinitions: hostedToolDefinitions, scanTests: callScan, verifyFault, reviewStryker, ToolInputError,
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  } catch {
    if (!res.headersSent) replyError(res, 500, -32603, 'Prune Tests could not complete this request.')
  } finally {
    await server.close()
  }
}
