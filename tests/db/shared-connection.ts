import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { presetRights, type SiteSelection } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections } from '@crawlfoundry/core'
import type { Channel, Program } from '../agent.ts'
import type { TestSystem } from '../setup.ts'

// A connection for websites of several customers, made by the owner in the browser.
export async function connect(
  t: Pick<TestSystem, 'app' | 'fixture'>,
  origin: string,
  selection: SiteSelection,
  { sites, channel = 'api' }: { sites?: WorkspaceId[]; channel?: Channel } = {},
): Promise<Program> {
  const { owner, org } = t.fixture
  const created = await agentConnections.createConnection(t.app, owner, org, origin, {
    label: 'Agency',
    rights: presetRights('buy'),
    kind: channel,
    lifetimeDays: null,
    requestId: randomUUID(),
    selection,
    ...(sites && { sites }),
  })
  return { ...created, channel, address: new URL(created.resource).pathname }
}
