import type { Database } from '@crawlfoundry/database'
import { finishRemovals } from '@crawlfoundry/core/github-accounts'
import { logError } from '@crawlfoundry/core/log'
import { repositoryService } from '@crawlfoundry/core/repository'
import type { GithubRuntime } from './github-runtime.ts'
import { publicationDriver } from './publication-driver.ts'

// A removed account that GitHub has not confirmed yet is ended here, without a page
// or a person. GitHub accepts the same removal twice, so two servers may run it at once.
export function removalDriver(
  db: Database,
  release: Parameters<typeof finishRemovals>[1],
  interval = 600_000,
) {
  let running: Promise<void> | undefined
  function run() {
    running ??= finishRemovals(db, release)
      .catch((error: unknown) => logError('github.removals_failed', error))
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

// What goes on with GitHub while nobody has a page open.
export function githubDriver(
  db: Database,
  github: (Pick<GithubRuntime, 'integration' | 'connect'> & { drive?: boolean }) | undefined,
) {
  const drivers = github?.drive
    ? [
        publicationDriver(db, repositoryService(db, github.integration)),
        ...(github.connect ? [removalDriver(db, github.connect.release)] : []),
      ]
    : []
  return { close: () => Promise.all(drivers.map((driver) => driver.close())) }
}
