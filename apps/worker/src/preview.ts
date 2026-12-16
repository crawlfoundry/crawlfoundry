// Optional, local website and DNS fixtures. Each runs in a separate unprivileged
// container. Only the HTTP origin can read the operator's public static export.
import { createSocket } from 'node:dgram'
import { createServer, type ServerResponse } from 'node:http'
import { constants, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { previewPolicy } from './gateway/network.ts'

function dns() {
  const { origin, own, net } = previewPolicy('dns')
  const host = new URL(origin).hostname
  const labels = host
    .split('.')
    .map((part) => Buffer.concat([Buffer.from([part.length]), Buffer.from(part)]))
  const name = Buffer.concat([...labels, Buffer.alloc(1)])
  const socket = createSocket('udp4')
  socket.on('message', (query, peer) => {
    if (
      peer.address !== net.browser ||
      query.length !== 16 + name.length ||
      query.readUInt16BE(4) !== 1 ||
      !query.subarray(12, 12 + name.length).equals(name) ||
      query.readUInt16BE(query.length - 2) !== 1
    )
      return
    const type = query.readUInt16BE(query.length - 4)
    if (type !== 1 && type !== 28) return
    // One authoritative A record, no AAAA records, zero TTL. No forwarding.
    const header = Buffer.alloc(12)
    header.writeUInt16BE(query.readUInt16BE(0))
    header.writeUInt16BE(0x8500, 2)
    header.writeUInt16BE(1, 4)
    header.writeUInt16BE(type === 1 ? 1 : 0, 6)
    const record = Buffer.from([
      192,
      12,
      0,
      1,
      0,
      1,
      0,
      0,
      0,
      0,
      0,
      4,
      ...net.site.split('.').map(Number),
    ])
    socket.send(
      Buffer.concat([header, query.subarray(12), ...(type === 1 ? [record] : [])]),
      peer.port,
      peer.address,
    )
  })
  socket.bind(53, own, () => writeFileSync('/tmp/serving', 'dns'))
}
function end(res: ServerResponse, status: number) {
  res.writeHead(status, { 'content-length': 0 })
  res.end()
}
async function serve(path: string, res: ServerResponse) {
  const parts = decodeURIComponent(path).split('/').filter(Boolean)
  if (parts.some((part) => part.startsWith('.'))) return end(res, 404)
  const policy = path === '/robots.txt'
  // Resolve each segment relative to its already opened parent. A concurrent
  // rebuild cannot substitute a symlink after the access check.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let handle = await open('/srv/public', flags | constants.O_DIRECTORY)
  try {
    async function descend(name: string, directory = false) {
      const parent = handle
      handle = await open(
        '/proc/self/fd/' + parent.fd + '/' + name,
        flags | (directory ? constants.O_DIRECTORY : 0),
      )
      await parent.close()
    }
    for (const [index, part] of parts.entries()) await descend(part, index < parts.length - 1)
    let stat = await handle.stat()
    if (stat.isDirectory() && !policy) {
      if (!path.endsWith('/')) {
        res.writeHead(308, { location: path + '/' })
        res.end()
        return
      }
      await descend('index.html')
      stat = await handle.stat()
    } else if (!policy && !/\.html?$/i.test(path)) return end(res, 404)
    if (!stat.isFile() || stat.nlink !== 1) return end(res, policy ? 503 : 404)
    res.writeHead(200, {
      'content-type': (policy ? 'text/plain' : 'text/html') + '; charset=utf-8',
      'content-length': stat.size,
      'cache-control': 'no-store',
    })
    if (stat.size > 524288) {
      res.end()
      return
    }
    const data = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(data)
    res.end(data.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}
async function site() {
  const { origin, net, own } = previewPolicy('site')
  const host = new URL(origin).hostname
  const index = await open(
    '/srv/public/index.html',
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await index.stat()
    if (!info.isFile() || info.nlink !== 1) throw new Error('Expected readable public index.html')
  } finally {
    await index.close()
  }
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 3000, maxHeaderSize: 4096 },
    (req, res) => {
      const path = PagePath.safeParse(req.url)
      if (
        req.method !== 'GET' ||
        req.headers.host !== host ||
        req.socket.remoteAddress !== net.browser ||
        !path.success
      )
        return end(res, 403)
      serve(path.data, res).catch((err: unknown) => {
        if (res.headersSent) res.destroy()
        else end(res, err instanceof Error && 'code' in err && err.code === 'ENOENT' ? 404 : 503)
      })
    },
  )
  server.maxConnections = 4
  server.listen(80, own, () => writeFileSync('/tmp/serving', 'site'))
}
switch (process.argv[2] ?? '') {
  case 'site':
    await site()
    break
  case 'dns':
    dns()
    break
  default:
    throw new Error('Expected local preview service')
}
