import { get } from 'node:http'
const host = new URL(process.env.CF_ORIGIN).host
const req = get(
  {
    hostname: '127.0.0.1',
    port: 3000,
    path: '/health',
    headers: { host },
    signal: AbortSignal.timeout(10000),
  },
  (res) => {
    res.resume()
    process.exitCode = res.statusCode === 204 ? 0 : 1
  },
)
req.on('error', () => {
  process.exitCode = 1
})
