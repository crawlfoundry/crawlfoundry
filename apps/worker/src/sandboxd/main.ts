import { chmod } from 'node:fs/promises'
import { createServer } from 'node:net'
import { MissingKvm } from '@crawlfoundry/core/sandboxd'
import { prepare } from './firecracker.ts'
import { checkedReply, endpoint, frame, jobDigest, privateEndpoint, Request } from './protocol.ts'

// PID 1 of a fresh, disposable container. Accept one worker connection only.
// An unconditional PID-namespace teardown also handles a stuck VMM or client.
async function serve() {
  await privateEndpoint(false)
  process.umask(0o077)
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  const boot = await prepare(stop.signal)
  stop.signal.throwIfAborted()
  const server = createServer((socket) => {
    server.close()
    socket.on('error', cancel).once('close', cancel).once('end', cancel)
    const run = async () => {
      const request = Request.parse(JSON.parse(await frame(socket, stop.signal)))
      const job = jobDigest(request)
      if (job !== process.env.CF_SANDBOX_JOB) throw new Error('Unexpected sandbox job')
      const { program, snapshot, ...identity } = request
      const result = await boot(program, stop.signal, snapshot?.files)
      stop.signal.throwIfAborted()
      socket.end(JSON.stringify(checkedReply(request, { ...identity, job, result })) + '\n')
    }
    run().catch(() => {
      process.exitCode = 1
      socket.destroy()
    })
  })
  server.maxConnections = 1
  server.once('error', cancel)
  stop.signal.addEventListener('abort', () => server.close(), { once: true })
  server.listen(endpoint, () => {
    chmod(endpoint, 0o600).catch(cancel)
  })
}

setTimeout(() => process.exit(1), 60_000).unref()
serve().catch((error) => {
  process.exitCode = error instanceof MissingKvm ? MissingKvm.exitCode : 1
})
