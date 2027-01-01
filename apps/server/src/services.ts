import { digest, Fault } from '@crawlfoundry/core'
import { bearer, readerGuard, type Sessions } from './auth.ts'
import type { ReadPlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import type { RepositoryReader } from '@crawlfoundry/core/repository-change'
import type { Database, Principal } from '@crawlfoundry/database'
export type Services = {
  db: Database
  agentCatalog?: ReadPlatformCatalog
  applyTrackingPause?: () => Promise<void>
  actor: (request: Request) => Promise<Principal>
  // Files of connected repositories, for agents that hold a task.
  repository?: RepositoryReader
}

export function requestServices(
  db: Database,
  auth: Sessions,
  origin: string,
  repository?: RepositoryReader,
) {
  const guard = readerGuard(db)
  const services: Services = {
    db,
    ...(repository && { repository }),
    actor: async (req) => {
      if (req.headers.has('authorization')) return guard(bearer(req, 'api', origin))
      const actor = await auth.actor(req.headers)
      const session = req.headers.get('X-Crawl-Session')
      const access = req.headers.get('X-Crawl-Access')
      if (session === null && access === null) return actor
      if (actor.kind !== 'session' || session !== digest(actor.sessionId)) throw new Fault('forbidden')
      return access === null ? actor : { ...actor, expectedAccess: access }
    },
  }
  return { guard, services }
}
