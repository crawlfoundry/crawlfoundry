import { randomUUID } from 'node:crypto'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ChatTurnId } from '@crawlfoundry/contracts/chat'
import type { ChatChannel } from '@crawlfoundry/core/agent-catalog'
import type { ToolAccess } from '@crawlfoundry/core/chat-tools'
import { areaFixture } from '../area-fixture.ts'
import { pages, report } from '../db/content-fixture.ts'
import { keywords } from '../db/rankings-fixture.ts'

const paths = new Set([
  '/',
  ...Object.values(pages).flatMap((html) =>
    Array.from(html.matchAll(/<a href="([^"]+)"/g), (match) => match[1]!),
  ),
])
const inventory = [...paths].map((path) => ({ path, status: pages[path] ? 200 : 404 }))

// Use the best observed page per phrase as a manual reading in both fixtures.
const readings = (report.queryPages ?? [])
  .filter((row) => row.position !== null)
  .sort((a, b) => a.position! - b.position!)
  .filter((row, i, all) => all.findIndex((other) => other.name === row.name) === i)
  .map(({ name, page, position }) => ({ phrase: name, url: page, position: position! }))
const library = keywords(readings.map(({ phrase }) => ({ phrase, topic: null })))
export const garden = {
  inventory,
  readings,
  library,
  competitors: ['rival1.example', 'rival2.example'],
  referrers: [
    { domain: 'zeitung.example', links: 3, rank: 510 },
    { domain: 'verein.example', links: 1, rank: 120 },
  ],
  prompts: [{ text: 'Welche Gärtnerei in Berlin ist gut?', brand: 'Gartenbau Beispiel' }],
  answers: [{ model: 'gpt-5', response: 'Gartenbau Beispiel in Berlin.' }],
  measurements: [areaFixture(Date.now() - 86400000)],
  profiles: [],
  reports: [{ title: 'Garten im Oktober', version: 1 }],
  domains: [],
  tasks: [],
  audits: [inventory],
}
export type Garden = typeof garden
export const path = { org: 'garden', site: 'garden' }
export type Query =
  | 'audit.run'
  | 'audit.runs'
  | 'audit.pages'
  | 'content.pages'
  | 'keywords.list'
  | 'keywords.summary'
  | 'rankings.table'
  | 'rankings.summary'
  | 'competitors.list'
  | 'backlinks.domains'
  | 'ai_visibility.summary'
  | 'ai_visibility.answers'
  | 'local.measurements'
  | 'local.profiles'
  | 'reports.list'
  | 'domains.list'
  | 'actions.tasks'

// Only the sample site, with no external providers, files or live credentials.
function sampleRows(id: string, input: Record<string, unknown>, ids: string[]) {
  const { inventory, readings, competitors, domains, tasks, audits } = garden
  const run = { pages: inventory.length, number: audits.length, complete: true }
  const items = readings.map((row, i) => ({ ...row, id: ids[i], device: library.device }))
  const positions = readings.map((row) => row.position)
  const distribution = {
    top3: positions.filter((n) => n <= 3).length,
    top10: positions.filter((n) => n <= 10).length,
    top100: positions.filter((n) => n <= 100).length,
  }
  switch (id) {
    case 'audit.run':
      return run
    case 'audit.runs':
      return { items: [run] }
    case 'audit.pages':
    case 'content.pages': {
      const search = (typeof input.search === 'string' ? input.search : '').toLowerCase()
      const selected = inventory.filter(
        ({ path, status }) => path.includes(search) && (input.state !== 'errors' || status >= 400),
      )
      return { ...(id === 'audit.pages' && { run }), items: selected }
    }
    case 'keywords.list':
    case 'rankings.table':
      return { items }
    case 'keywords.summary':
      return { total: items.length, tracked: items.length, ...distribution }
    case 'rankings.summary':
      return {
        keywords: items.length,
        current: {
          ...distribution,
          averagePosition:
            Math.round((positions.reduce((sum, n) => sum + n, 0) / positions.length) * 10) / 10,
        },
      }
    case 'competitors.list':
      return { items: competitors.map((domain) => ({ domain })) }
    case 'backlinks.domains':
      return { items: garden.referrers.filter((row) => !input.search || row.domain === input.search) }
    case 'ai_visibility.summary':
      return { questions: garden.prompts.length, total: { answers: garden.answers.length } }
    case 'ai_visibility.answers':
      return { items: garden.answers.map(({ model, response }) => ({ model, excerpt: response })) }
    case 'local.measurements':
      return { items: garden.measurements.map(({ phrase }) => ({ phrase })) }
    case 'local.profiles':
      return { items: garden.profiles }
    case 'reports.list':
      return { items: garden.reports }
    case 'domains.list':
      return { items: domains }
    case 'actions.tasks':
      return { items: tasks }
    default:
      return null
  }
}

export function offline(): Pick<ToolAccess, 'query' | 'lease'> {
  const ids = readings.map(() => randomUUID())
  const lease = {
    turnId: ChatTurnId.parse(randomUUID()),
    generation: 1,
    organizationId: OrganizationId.parse(randomUUID()),
    workspaceId: WorkspaceId.parse(randomUUID()),
    subject: 'garden',
    proof: 'a'.repeat(64),
  }
  const answer = (
    { chat, capability, input }: Parameters<ChatChannel>[0],
    signal?: AbortSignal,
  ): Awaited<ReturnType<ChatChannel>> => {
    if (chat !== lease || signal?.aborted) return { ok: false, error: 'forbidden' }
    const supported = Object.entries(input).every(([key, value]) => {
      if (key === 'limit' || key === 'fields') return true
      if (key === 'auditId') return value === 'latest' || value === String(garden.audits.length)
      if (key === 'state') return value === 'confirmed' || value === 'errors'
      return (
        key === 'search' && ['audit.pages', 'content.pages', 'backlinks.domains'].includes(capability)
      )
    })
    const data = supported && sampleRows(capability, input, ids)
    if (!data) return { ok: false, error: 'unavailable' }
    if (!('items' in data)) return { ok: true, data: { data, page: null, missing: [] } }
    const total = data.items.length
    const fields = input.fields
    const items = data.items
      .slice(0, Number(input.limit ?? total))
      .map((row) =>
        Array.isArray(fields) && !fields.includes('all')
          ? Object.fromEntries(
              Object.entries(row).filter(([key]) => key === 'id' || fields.includes(key)),
            )
          : row,
      )
    return { ok: true, data: { data: { ...data, items }, page: { total }, missing: [] } }
  }
  const query: ChatChannel = (request, signal) => Promise.resolve(answer(request, signal))
  return { lease, query }
}
