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
