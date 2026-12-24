import type { Database } from '@crawlfoundry/database'
import { openPublications } from '@crawlfoundry/database/repository'
import type { repositoryService } from '@crawlfoundry/core/repository'
import { logError } from '@crawlfoundry/core/log'

type Attempt = { state: string; count: number; next: number }
const first = 30_000
const longest = 600_000
const rare = 3_600_000

// One approval covers the pull request and the merge. This loop carries an
// approved change on while GitHub checks it, so nobody has to keep a page open.
// It acts as the person who approved, through the same checked entry point, and
// it can never approve anything itself. Two servers may run it at once: every
// step is a compare-and-set in the database.
export function publicationDriver(
  db: Database,
  service: Pick<ReturnType<typeof repositoryService>, 'act'>,
  { interval = first, now = Date.now }: { interval?: number; now?: () => number } = {},
) {
  const attempts = new Map<string, Attempt>()
  let running: Promise<void> | undefined
  async function pass() {
    const open = await openPublications(db)
    const keys = new Set(open.map((row) => row.packageId as string))
    for (const key of attempts.keys()) if (!keys.has(key)) attempts.delete(key)
    for (const { actor, workspaceId, packageId } of open) {
      const last = attempts.get(packageId)
      if (last && last.next > now()) continue
      const state = await service.act(actor, workspaceId, packageId, { action: 'reconcile' }).then(
        (result) => result.state as string,
        (error: unknown) => {
          logError('repository.publication_failed', error)
          return 'failed'
        },
      )
      const count = last?.state === state ? last.count + 1 : 0
      attempts.set(packageId, {
        state,
        count,
        // After about two hours only a person or a slow host is still missing.
        next: now() + (count > 16 ? rare : Math.min(longest, first * 2 ** Math.min(count, 10))),
      })
    }
  }
  function run() {
    running ??= pass()
      .catch((error: unknown) => logError('repository.publications_failed', error))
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
