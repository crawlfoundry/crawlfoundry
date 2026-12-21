import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { local } from '../../tools/local.ts'

export async function suggestionGateway(
  stack: AsyncDisposableStack,
  respond: (body: string, res: ServerResponse) => void,
) {
  const token = 'synthetic-key-for-the-disposable-gateway'
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    if (
      req.url !== '/v1/suggest' ||
      req.method !== 'POST' ||
      req.headers.authorization !== 'Bearer ' + token
    ) {
      res.writeHead(400).end()
      return
    }
    req.on('data', (value: Buffer) => chunks.push(value))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      respond(body, res)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  stack.defer(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return stack.use(await local({ autocomplete: { address: 'http://127.0.0.1:' + address.port, token } }))
}
