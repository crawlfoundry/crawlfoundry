import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { closures, type Database } from '@crawlfoundry/database'
import { logError } from '@crawlfoundry/core/log'

// Only the server reaches the GitHub service. After the deletion of a website its
// repository leaves that service too. A failed call stays open for the next pass.
export function closureDriver(
  db: Database,
  release: (workspaceId: WorkspaceId) => Promise<void>,
  interval = 60_000,
) {
  let running: Promise<void> | undefined
  async function pass() {
    for (let open = await closures.erasedRepositories(db, []); open.length;) {
      const done: WorkspaceId[] = []
      for (const id of open)
        await release(id).then(
          () => done.push(id),
          (error: unknown) => logError('closure.repository_failed', error),
        )
      open = await closures.erasedRepositories(db, done)
      if (done.length === 0) return
    }
  }
  function run() {
    running ??= pass()
      .catch((error: unknown) => logError('closure.repositories_failed', error))
      .finally(() => {
        running = undefined
      })
    return running
  }
  const timer = setInterval(() => {
    run().catch(() => undefined)
  }, interval)
  timer.unref()
  return {
    run,
    async close() {
      clearInterval(timer)
      await running
    },
  }
}

type Service = {
  drive?: unknown
  integration: { release?: (workspaceId: WorkspaceId) => Promise<void> }
}
// Without the service there is nothing to forget.
export const departureDriver = (db: Database, github: Service | undefined) =>
  github?.drive
    ? closureDriver(db, async (id) => github.integration.release?.(id))
    : { close: () => Promise.resolve() }
