import type { AgentArea, MissingReason } from '@crawlfoundry/contracts/agent/common'
import {
  Purchases,
  PurchasesInput,
  type ProjectContext,
  type PurchasedData,
} from '@crawlfoundry/contracts/agent/sites'
import {
  addresses,
  agentContext,
  purchasedData,
  withheldAnswers,
  withheldLocalMeasurements,
} from '@crawlfoundry/core'
import { withheldMarket } from '@crawlfoundry/core/market-access'
import { refused } from './overview.ts'
import { slice } from './paging.ts'
import { capability, type Actor, type Call } from './registry.ts'

// What was bought in every area, for project_context. An area that sells adds its part here.
type Held = { rows: purchasedData.PurchasedRow[]; withheld: boolean }
type PurchasedPart = { area: AgentArea; read: (call: Call, actor: Actor) => Promise<Held> }

const market = (area: AgentArea, group: 'keywords' | 'backlinks'): PurchasedPart => ({
  area,
  read: async ({ db, site }, actor) => ({
    rows: await purchasedData.purchasedDomains(db, actor, site.id, group),
    withheld: (await withheldMarket(db, actor, site.id, group, null)).length > 0,
  }),
})
const parts: PurchasedPart[] = [
  {
    area: 'keywords',
    read: async ({ db, site }, actor) => ({
      rows: await purchasedData.purchasedKeywords(db, actor, site.id),
      withheld:
        (await agentContext.withheldKeywordData(db, actor, site.id)).length > 0 ||
        (await agentContext.withheldSecond(db, actor, site.id, null)).length > 0,
    }),
  },
  {
    area: 'research',
    read: ({ db, site }, actor) => purchasedData.purchasedResearch(db, actor, site.id),
  },
  {
    area: 'rankings',
    read: async ({ db, site }, actor) => ({
      rows: await purchasedData.purchasedRankings(db, actor, site.id),
      withheld: (await agentContext.withheldKeywordData(db, actor, site.id)).includes('serp'),
    }),
  },
  {
    area: 'local',
    read: async ({ db, site }, actor) => ({
      rows: await purchasedData.purchasedGrids(db, actor, site.id),
      withheld: (await withheldLocalMeasurements(db, actor, site.id)) > 0,
    }),
  },
  {
    area: 'ai_visibility',
    read: async ({ db, site }, actor) => ({
      rows: await purchasedData.purchasedAnswers(db, actor, site.id),
      withheld: (await withheldAnswers(db, actor, site.id)).length > 0,
    }),
  },
  {
    area: 'ai_visibility',
    read: ({ db, site }, actor) => purchasedData.purchasedChecks(db, actor, site.id),
  },
  market('domains', 'keywords'),
  {
    area: 'domains',
    read: ({ db, site }, actor) => purchasedData.purchasedFigures(db, actor, site.id),
  },
  market('backlinks', 'backlinks'),
  {
    area: 'local',
    read: ({ db, site }, actor) => purchasedData.purchasedBusinesses(db, actor, site.id),
  },
  {
    area: 'audit',
    read: async ({ db, site }, actor) => ({
      rows: await purchasedData.purchasedCrawl(db, actor, site.id),
      withheld: false,
    }),
  },
]
// Newest first. An area without the right to read it, or switched off, names the reason.
export async function purchased(call: Call, areas?: readonly AgentArea[]) {
  const items: PurchasedData[] = []
  const hidden: { area: AgentArea; reason: MissingReason }[] = []
  for (const { area, read } of parts) {
    if (areas && !areas.includes(area)) continue
    const actor = call.as(area, 'read')
    const held = actor && (await read(call, actor).catch(refused))
    // Two parts of one area name the same reason once.
    const reason = !held ? 'no_right' : held.withheld ? 'not_shared' : null
    if (reason && !hidden.some((entry) => entry.area === area && entry.reason === reason))
      hidden.push({ area, reason })
    for (const row of held?.rows ?? []) items.push({ area, ...row })
  }
  items.sort((a, b) => b.measuredAt.localeCompare(a.measuredAt))
  return { items, hidden }
}
export function stateOfPurchases(items: readonly PurchasedData[]): ProjectContext['purchased'] {
  const number = (state: PurchasedData['state']) => items.filter((row) => row.state === state).length
  const ends = items.flatMap(({ current, freshUntil }) => (current && freshUntil ? [freshUntil] : []))
  return {
    current: number('current'),
    partly: number('partly'),
    outdated: number('outdated'),
    nextOutdatedAt: ends.sort()[0] ?? null,
  }
}

export const purchases = capability({
  id: 'sites.purchases',
  right: 'read',
  paged: true,
  title: { de: 'Schon Gekauftes', en: 'What was bought' },
  text: {
    de: 'Gekaufte Daten der Website, ihr Alter und bis wann niemand sie noch einmal kaufen muss.',
    en: 'Bought data of the website, its age and until when nobody has to buy it again.',
  },
  input: PurchasesInput,
  output: Purchases,
  rest: { method: 'GET', path: '/context/purchases' },
  untrusted: ['items.detail'],
  example: {},
  async run(call, { areas, state }) {
    const { items: all, hidden } = await purchased(call, areas)
    const { items, ...rest } = slice(call.page, state ? all.filter((row) => row.state === state) : all)
    return {
      ...rest,
      data: { hidden, items },
      asOf: all[0] ? Date.parse(all[0].measuredAt) : null,
      source: 'purchased',
      link: addresses.sitePaths.dashboard,
    }
  },
})
