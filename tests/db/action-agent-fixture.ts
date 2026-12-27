import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import {
  agentModels,
  type Database,
  type agents,
  bind,
  listScopes,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentId, AgentRunId, type ConfigureAgent } from '@crawlfoundry/contracts/agents'
import { type TestSystem } from '../setup.ts'

export async function installAgentCatalog(db: Database) {
  const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
  const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
  const { catalog } = buildCatalog(data, [], null, Date.now())!
  if (!(await db.entry((tx) => agentModels.save(tx, catalog, null))))
    throw new Error('Expected an empty catalog')
  return catalog
}

export const day = 86_400_000
const digest = 'a'.repeat(64)
export const fixed = {
  policy: 'fixed',
  fixedModel: { provider: 'crawlfoundry', model: 'cf-agent-1' },
} as const

export function agent(
  type: ConfigureAgent['type'],
  budgetCents: number,
  workspaceId: WorkspaceId | null = null,
) {
  return {
    agentId: AgentId.parse(randomUUID()),
    type,
    workspaceId,
    name: null,
    instructions: '',
    workTypes: [],
    pace: 'daily',
    state: 'active',
    budgetCents,
    model: type === 'strategist' ? fixed : { policy: 'auto' },
  } satisfies ConfigureAgent
}
export function org<T>(t: TestSystem, who: Principal, run: (tx: Tx) => Promise<T>) {
  return t.app.write(who, run)
}
export function site<T>(
  t: TestSystem,
  who: Principal,
  w: WorkspaceId,
  mode: 'read' | 'start',
  run: (tx: Tx, s: Scope) => Promise<T>,
) {
  const call = async (tx: Tx) => {
    const [scope] = await listScopes(tx, w)
    if (!scope) throw Object.assign(new Error('no scope'), { code: 'forbidden' })
    await bind(tx, scope, mode)
    return run(tx, scope)
  }
  return mode === 'read' ? t.app.read(who, call) : t.app.write(who, call)
}
export async function task(t: TestSystem, w: WorkspaceId, fingerprint: string = randomUUID()) {
  const result = await t.admin.query<{ id: string; decision: string | null }>(
    `INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
     VALUES($1,$2,$3,$4) RETURNING id,decision`,
    [w, t.fixture.owner.subject, fingerprint, Date.now() - day],
  )
  return { id: PackageId.parse(result.rows[0]?.id), decision: result.rows[0]?.decision ?? null }
}
export function admission(
  a: { agentId: AgentId },
  w: WorkspaceId,
  maximumCents: number,
  extra: Partial<agents.Admission> = {},
) {
  return {
    runId: AgentRunId.parse(randomUUID()),
    agentId: a.agentId,
    workspaceId: w,
    packageId: null,
    wakeId: null,
    request: randomUUID(),
    provider: 'crawlfoundry',
    model: 'cf-agent-1',
    chosenBy: 'fixed',
    connectionId: null,
    playbookVersion: 'playbook-1',
    knowledgeVersion: 'knowledge-1',
    briefVersion: null,
    inputDigest: digest,
    maximumCents,
    priceVersion: 1,
    at: Date.now(),
    ...extra,
  } satisfies agents.Admission
}
