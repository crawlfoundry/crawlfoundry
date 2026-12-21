// Linux test only. This process is mounted into a gatewayless, disposable
// network in place of its two fixtures. It cannot resolve or forward requests.
import { createSocket } from 'node:dgram'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'

const slot = Number(process.env.CF_PREVIEW_SLOT)
if (!Number.isInteger(slot) || slot < 0 || slot > 31) throw new Error('Missing local slot')
const ip = (index) => '93.184.216.' + (slot * 8 + index)
const role = process.argv[2]
const own = ip(role === 'dns' ? 3 : 2)
const addresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => !a.internal)
if (addresses.length !== 1 || addresses[0].address !== own) throw new Error('Isolated test only')
const mode = () => readFileSync('/lab/mode', 'utf8').trim()
const ready = () => writeFileSync('/tmp/serving', role)
if (role === 'dns') {
  const sink = createServer((_, res) => res.end('unexpected'))
  sink.on('connection', () => console.log('PROTECTED_CONNECTION'))
  const dns = createSocket('udp4')
  let previous,
    questions = 0
  dns.on('message', (query, peer) => {
    if (peer.address !== ip(4) || query.length < 17 || query.readUInt16BE(4) !== 1) return
    const type = query.readUInt16BE(query.length - 4)
    if (type !== 1 && type !== 28) return
    const test = mode()
    if (previous !== test) {
      questions = 0
      previous = test
    }
    if (type === 1) questions++
    const changed = test === 'rebind' && questions >= 3
    if (changed && type === 1) console.log('CHANGED_DNS')
    const bytes = ip(changed ? 3 : 2)
      .split('.')
      .map(Number)
    const value = type === 1 ? bytes : test === 'mapped' ? [...Buffer.alloc(10), 255, 255, ...bytes] : []
    if (type === 28 && value.length) console.log('MAPPED_DNS')
    const answer = Buffer.from(query)
    answer.writeUInt16BE(0x8500, 2)
    answer.writeUInt16BE(value.length ? 1 : 0, 6)
    const record = value.length
      ? Buffer.from([192, 12, 0, type, 0, 1, 0, 0, 0, 0, 0, value.length, ...value])
      : Buffer.alloc(0)
    dns.send(Buffer.concat([answer, record]), peer.port, peer.address)
  })
  sink.listen(80, own, () => dns.bind(53, own, ready))
} else if (role === 'site') {
  createServer((req, res) => {
    const test = mode()
    if (
      req.socket.remoteAddress !== ip(4) ||
      req.headers.host !== 'studio.example' ||
      req.headers.cookie ||
      req.headers.authorization ||
      req.method !== 'GET'
    )
      console.log('BAD_REQUEST')
    const redirect = (location) => {
      res.writeHead(302, { location })
      res.end()
    }
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      return res.end('User-agent: *\nDisallow: /closed\n')
    }
    if (req.url === '/') {
      if (test === 'redirect') return redirect('http://' + ip(3) + '/closed')
      if (test === 'metadata') return redirect('http://169.254.169.254/closed')
      if (test === 'rebind' || test === 'allowed') return redirect('/next')
      if (test === 'oversize') {
        const html = Buffer.alloc(Number(process.argv[3]), 'x')
        res.writeHead(200, { 'content-type': 'text/html', 'content-length': html.length })
        return res.end(html)
      }
      if (test === 'unsupported') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        return res.end('not html')
      }
    }
    if (req.url !== '/next' || test !== 'allowed') console.log('BAD_REQUEST')
    else console.log('ALLOWED_REDIRECT')
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(
      '<html lang="en"><title>Read only</title><h1>Read only</h1><a href="/closed">Hidden</a><script src="/closed"></script><iframe src="/closed"></iframe><link rel="stylesheet" href="/closed"><img src="http://' +
        ip(3) +
        '/closed" alt="">',
    )
  }).listen(80, own, ready)
} else throw new Error('Unknown fixture role')
