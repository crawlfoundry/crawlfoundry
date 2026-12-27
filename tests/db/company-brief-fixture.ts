import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Client } from 'pg'
import type { WriteCompanyBrief } from '@crawlfoundry/contracts/company'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { companyBriefs } from '@crawlfoundry/core/company-brief'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { agentModels, type Database, type Principal } from '@crawlfoundry/database'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
export const offerLine = 'Verkauft Gartenmöbel aus Holz in Tirol.'
export const audienceLine = 'Kunden sind Hausbesitzer.'
export const written = offerLine + ' ' + audienceLine
export const answer = (input: unknown, costUsd = '0.002') =>
  JSON.stringify({
    id: 'gen-local',
    choices: [
      {
        message: {
          content: null,
          tool_calls: [
            { id: '1', function: { name: 'describe_company', arguments: JSON.stringify(input) } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 900, completion_tokens: 90, cost: Number(costUsd) },
  })
export const useful = { enough: true, offer: offerLine, audience: audienceLine }

type System = { app: Database; worker: Database; admin: Client; owner: Principal }
// The operator's own model account, a model list and a played supplier.
export async function briefSystem({ app, worker, admin, owner }: System, automatic = true) {
  const probes = buildCatalog(data, [], null, 1)!.untested.map(({ release }) => {
    return { release, passed: true as const, costUsd: '0.001', testedAt: 5 }
  })
  const { catalog } = buildCatalog(data, probes, null, Date.now())!
  assert.equal(await worker.process((tx) => agentModels.save(tx, catalog, null)), true)
  await admin.query('UPDATE app.installation SET operator_id=$1', [
    owner.kind === 'session' ? owner.subject : null,
  ])
  // Outside self-hosting the operator works only with the second step.
  await admin.query(
    'UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=(SELECT operator_id FROM app.installation)',
  )
  const key = randomBytes(32)
  const hub = providerHub(app, key)
  const service = providerSettingsService(app, key, hub, () => Promise.resolve('{}'))
  const saved = await service.save(owner, {
    kind: 'openrouter',
    version: 0,
    secret: 'local-synthetic-key',
    settings: { models: ['older/model'], eurPerUsd: '1', monthlyLimitCents: 10_000 },
  })
  assert.ok(saved.ok)
  assert.equal((await service.test(owner, { kind: 'openrouter', version: 1 })).outcome, 'ok')
  const sent: string[] = []
  const play = { reply: () => Promise.resolve(answer(useful)) }
  const options = {
    hub,
    send: (request: { body?: string }) => {
      sent.push(request.body ?? '')
      return play.reply()
    },
  }
  return { sent, play, briefs: companyBriefs(app, { ...options, automatic }), options, key }
}

export const auto = { policy: 'auto' } as const
export const order = (extra: Partial<WriteCompanyBrief> = {}): WriteCompanyBrief => ({
  selection: auto,
  language: 'de',
  maximumCents: 2,
  automatic: true,
  request: randomUUID(),
  source: { kind: 'stored' },
  ...extra,
})
// This model costs 3 cents at most, or 4 with the markup of the Cloud.
export const dearer = { policy: 'chosen' as const, models: ['anthropic/claude-sonnet-5.6'] }
// A click on a text the person brings along. It needs no audit.
export const click = (maximumCents: number, extra: Partial<WriteCompanyBrief> = {}) =>
  order({
    ...{ selection: dearer, automatic: false, maximumCents },
    source: { kind: 'document', text: 'Holzmöbel. '.repeat(40) },
    ...extra,
  })
export const usage = async (admin: Client) => {
  const { rows } = await admin.query<{ maximum: number; cost: number | null }>(
    "SELECT maximum_cents AS maximum,cost_cents AS cost FROM app.provider_usage WHERE kind='openrouter' ORDER BY created_at",
  )
  return rows
}
