import { once } from 'node:events'
import { chmod, lstat, rm } from 'node:fs/promises'
import { githubBroker, githubServer } from './github-broker.ts'
import { checkSocketDirectory, endpoint } from './github-protocol.ts'
import { storeDirectory } from './github-store.ts'

async function start() {
  const { CF_ORIGIN: origin, CF_EPOCH: epoch } = process.env
  if (!origin || !epoch || process.getuid?.() !== 10001 || process.getgid?.() !== 10001)
    throw new Error('Invalid broker identity')
  await checkSocketDirectory()
  if (process.env.CF_GITHUB_STORE === undefined) {
    const secret = await lstat('/run/secrets/github-app')
    if (secret.uid !== 10001 || (secret.mode & 0o7777) !== 0o400 || process.env.CF_SECRET_DIR)
      throw new Error('Invalid broker secret mount')
  } else {
    const store = await lstat(storeDirectory)
    if (!store.isDirectory() || store.uid !== 10001 || (store.mode & 0o7777) !== 0o700)
      throw new Error('Invalid broker store mount')
    // This service restarts on its own. A socket left by a crash would block it.
    await rm(endpoint, { force: true })
  }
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
