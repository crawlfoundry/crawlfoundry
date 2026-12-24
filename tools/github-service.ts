import { githubBroker, githubServer } from '../apps/server/src/github-broker.ts'

// The process behind github-local.ts. An installation runs github-broker-main.ts
// instead, which also checks its Linux user, volume and socket directory.
async function run() {
  // It ends with the application, also when that one crashes or stops early.
  // Its file is replaced in one step, so an exit never leaves half of it.
  process.once('disconnect', () => process.exit())
  if (!process.connected) process.exit()
  const { CF_ORIGIN, CF_EPOCH, CF_GITHUB_DIRECTORY, CF_GITHUB_SOCKET } = process.env
  if (!CF_ORIGIN || !CF_EPOCH || !CF_GITHUB_DIRECTORY || !CF_GITHUB_SOCKET)
    throw new Error('Start this service only through the local development')
  const context = { origin: CF_ORIGIN, epoch: CF_EPOCH }
  const server = githubServer(await githubBroker(context, process.env, undefined, CF_GITHUB_DIRECTORY))
  process.umask(0o177)
  server.listen(CF_GITHUB_SOCKET)
}

run().catch(() => {
  process.stderr.write('Local GitHub service unavailable\n')
  process.exit(1)
})
