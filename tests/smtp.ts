import { once } from 'node:events'
import { createServer, type AddressInfo, type Socket } from 'node:net'

// A loopback SMTP relay for tests. It never forwards anything.
export async function fakeSmtp(
  options: {
    capabilities?: string[]
    reply?: (line: string) => string | undefined
    dataReply?: string | null
  } = {},
) {
  const commands: string[] = []
  const messages: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => undefined)
    let buffer = ''
    let body: string[] | undefined
    let login = 0
    socket.write('220 fake ESMTP\r\n')
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1')
      let index
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        if (body) {
          if (line === '.') {
            messages.push(body.join('\r\n'))
            body = undefined
            if (options.dataReply === null) socket.end()
            else socket.write((options.dataReply ?? '250 queued') + '\r\n')
          } else body.push(line)
          continue
        }
        commands.push(line)
        const custom = options.reply?.(line)
        if (custom) {
          socket.write(custom + '\r\n')
          continue
        }
        const verb = (line.split(' ')[0] ?? '').toUpperCase()
        if (login > 0) {
          login = login === 2 ? 0 : 2
          socket.write(login ? '334 UGFzc3dvcmQ6\r\n' : '235 ok\r\n')
        } else if (verb === 'EHLO') {
          const caps = ['fake', ...(options.capabilities ?? ['AUTH PLAIN LOGIN'])]
          socket.write(
            caps.map((c, i) => (i === caps.length - 1 ? '250 ' : '250-') + c).join('\r\n') + '\r\n',
          )
        } else if (verb === 'AUTH' && line.toUpperCase() === 'AUTH LOGIN') {
          login = 1
          socket.write('334 VXNlcm5hbWU6\r\n')
        } else if (verb === 'AUTH') socket.write('235 ok\r\n')
        else if (verb === 'DATA') {
          body = []
          socket.write('354 go\r\n')
        } else if (verb === 'QUIT') {
          socket.end('221 bye\r\n')
        } else socket.write('250 ok\r\n')
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    commands,
    messages,
    async close() {
      for (const socket of sockets) socket.destroy()
      server.close()
      await once(server, 'close')
    },
    [Symbol.asyncDispose]() {
      return this.close()
    },
  }
}
