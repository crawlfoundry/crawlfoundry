import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { z } from 'zod'
import type { ComputerReply, StarterTask } from '@crawlfoundry/contracts/computer'
import { mcpName } from '../computer/programs.ts'
import { looksSecret, release } from '../computer/protocol.ts'
import { Denied, read } from '../computer/remote.ts'

const Rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(128), z.int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})
const Call = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) })
type Tools = Extract<StarterTask['request'], { kind: 'chat' }>['tools']

export async function serveTools(
  tools: Tools,
  call: (input: z.infer<typeof Call>) => Promise<ComputerReply>,
) {
  const key = randomBytes(32).toString('hex')
  let ready = false
  let host = ''
  async function answer(raw: string) {
    const { id, method, params } = Rpc.parse(JSON.parse(raw))
    if (id === undefined) return null
    const reply = (result: object) => ({ jsonrpc: '2.0', id, result })
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: z.string().catch('2025-06-18').parse(params?.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: mcpName, version: release },
        })
      case 'ping':
        return reply({})
      case 'tools/list':
        return reply({
          tools: tools.map(({ name, description, parameters: inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        })
      case 'tools/call': {
        const input = Call.parse(params)
        if (
          !ready ||
          !tools.some((tool) => tool.name === input.name) ||
          looksSecret(raw) ||
          raw.includes(key)
        )
          throw new Denied(403)
        const result = await call(input)
        return reply({ content: [{ type: 'text', text: result.content }] })
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } }
    }
  }
  const server = createServer({ requestTimeout: 5000 }, (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/mcp' ||
      req.headers.host !== host ||
      req.headers.origin !== undefined ||
      req.headers.authorization !== 'Bearer ' + key ||
      req.headers['content-type']?.split(';')[0] !== 'application/json'
    ) {
      res.writeHead(403).end()
      return
    }
    void read(req, 48_000)
      .then(answer)
      .then(
        (result) => {
          if (result === null) res.writeHead(202).end()
          else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
        },
        () => res.writeHead(400).end(),
      )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Denied(500)
  host = '127.0.0.1:' + address.port
  return {
    config: {
      [mcpName]: {
        type: 'http',
        url: 'http://' + host + '/mcp',
        headers: { Authorization: 'Bearer ' + key },
      },
    },
    enable() {
      ready = true
    },
    close() {
      ready = false
      server.close()
      server.closeAllConnections()
    },
  }
}
