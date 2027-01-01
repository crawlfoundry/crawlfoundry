import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { capabilities } from '@crawlfoundry/core/capabilities'
import type { Database, Principal } from '@crawlfoundry/database'
import type { Program } from '../agent.ts'
import type { exampleRates } from '../keyword-orders.ts'
import type { TestSystem } from '../setup.ts'

// Free texts in the answers of an area that nobody outside can write, by capability and path
// and each with the reason (untrusted.test.ts). An empty path speaks for the whole answer.
export type PlainTexts = Record<string, Record<string, string>>
// What tests/capabilities/<area>.ts gets to create the rows its examples name.
export type Prepared = {
  admin: TestSystem['admin']
  app: Database
  owner: Principal
  site: WorkspaceId
  org: string
  customer: string
}
// After the connections exist that call the examples, one for each area.
export type Connected = Prepared & {
  worker: TestSystem['worker']
  programFor: (area: (typeof capabilities.capabilities)[number]['area']) => Program
  origin: string
  keywordRates: ReturnType<typeof exampleRates>
}
