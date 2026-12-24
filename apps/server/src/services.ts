import type { RepositoryReader } from '@crawlfoundry/core/repository-change'
import type { Database, Principal } from '@crawlfoundry/database'
export type Services = {
  db: Database
  actor: (request: Request) => Promise<Principal>
  // Files of connected repositories, for agents that hold a task.
  repository?: RepositoryReader
}
