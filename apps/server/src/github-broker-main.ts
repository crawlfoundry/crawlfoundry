import { once } from 'node:events'
import { chmod, lstat } from 'node:fs/promises'
import { githubBroker, githubServer } from './github-broker.ts'
import { checkSocketDirectory, endpoint } from './github-protocol.ts'

async function start() {
  const { CF_ORIGIN: origin, CF_EPOCH: epoch } = process.env
  if (!origin || !epoch || process.getuid?.() !== 10001 || process.getgid?.() !== 10001)
    throw new Error('Invalid broker identity')
  await checkSocketDirectory()
  const secret = await lstat('/run/secrets/github-app')
  if (secret.uid !== 10001 || (secret.mode & 0o7777) !== 0o400 || process.env.CF_SECRET_DIR)
    throw new Error('Invalid broker secret mount')
  const server = githubServer(await githubBroker({ origin, epoch }, process.env))
  process.umask(0o117)
  server.listen(endpoint)
  await once(server, 'listening')
  await chmod(endpoint, 0o660)
  process.once('SIGTERM', () => server.close())
}

start().catch(() => {
  process.stderr.write('GitHub broker unavailable\n')
  process.exit(1)
})
