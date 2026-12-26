import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import {
  bulkLimit,
  readBulkTarget,
  type CandidateRow,
  type CandidatesInput,
  type CheckSource,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import { listLimit } from '@crawlfoundry/contracts/market-insights'
import {
  competitors,
  marketMarks,
  targetChecks as store,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { backlinkService } from './backlinks.ts'
import { competitorInsightService } from './competitor-insights.ts'
import { linkInsightService } from './link-insights.ts'
import { across } from './market-access.ts'
import { moduleQuery } from './modules.ts'

// Domains a website knows already, so nobody has to type them for a check. Every source is read
// the way its own view reads it. A program needs its right there.

type Found = { target: string; count: number | null }
// Not measured: an empty list only says that its data was never fetched.
type Source = { measured: boolean; found: Found[] }
const stored = (found: Found[]): Source => ({ measured: true, found })
const own = <T>() => z.custom<T>()
const areas: Partial<Record<CheckSource, AgentArea>> = {
  competitors: 'competitors',
  partners: 'competitors',
  gaps: 'competitors',
  backlinks: 'backlinks',
  serps: 'research',
}

const readers = {
  competitors: (db, actor, site) =>
    moduleQuery('keywords', db, actor, site, own<Source>(), async (tx, s) =>
      stored(
        (await competitors.confirmed(tx, s)).map(({ host, shared }) => ({
          target: host,
          count: shared,
        })),
      ),
    ),
  // Those somebody remembered for link building come first.
  async partners(db, actor, site) {
    const gaps: Found[] = []
    let measured = false
    let cursor: string | null | undefined
    do {
      const query = { limit: listLimit, ...(cursor && { cursor }) }
      const page = await competitorInsightService(db).linkGaps(actor, site, query)
      gaps.push(...page.rows.map(({ domain, rivals }) => ({ target: domain, count: rivals.length })))
      measured ||= page.compared.length > 0
      cursor = page.nextCursor
    } while (cursor && gaps.length < bulkLimit)
    const { rows } = await linkInsightService(db).marks(actor, site, {
      ...{ flag: 'important', limit: listLimit },
    })
    const counts = new Map(gaps.map(({ target, count }) => [target, count]))
    const marked = rows.map(({ domain }) => ({ target: domain, count: counts.get(domain) ?? null }))
    return { measured, found: [...marked, ...gaps] }
  },
  async backlinks(db, actor, site) {
    const { measured, rows } = await backlinkService(db).linking(actor, site)
    return { measured, found: rows.map(({ domain, links }) => ({ target: domain, count: links })) }
  },
  async gaps(db, actor, site) {
    const { measured, rows } = await competitorInsightService(db).gapRivals(actor, site)
    return { measured, found: rows.map(({ domain, keywords }) => ({ target: domain, count: keywords })) }
  },
  checks: (db, actor, site) =>
    moduleQuery('keywords', db, actor, site, own<Source>(), async (tx, s) => {
      const newest = { by: 'measuredAt', desc: true } as const
      const { rows } = await store.checked(tx, s, {}, { sort: newest, limit: 5000, offset: 0 })
      return stored(rows.map(({ target, lists }) => ({ target, count: lists.length })))
    }),
  serps: (db, actor, site) =>
    moduleQuery('keywords', db, actor, site, own<Source>(), async (tx, s) =>
      stored((await store.resultDomains(tx, s)).map(({ domain, count }) => ({ target: domain, count }))),
    ),
} satisfies Record<CheckSource, (db: Database, actor: Principal, site: WorkspaceId) => Promise<Source>>

// 'no_right': this program may not read the source.
export async function checkCandidates(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { source, q }: CandidatesInput,
  { limit, offset }: { limit: number; offset: number },
) {
  const area = areas[source]
  const read = (reader: Principal) => readers[source](db, reader, site)
  const answer = actor.kind === 'session' || !area ? await read(actor) : await across(actor, area, read)
  if (answer === 'no_right') return answer
  const { measured, found } = answer
  const Answer = own<{ total: number; rows: CandidateRow[]; measured: boolean }>()
  return moduleQuery('keywords', db, actor, site, Answer, async (tx, s) => {
    const home = readBulkTarget(s.domain)
    const words = q?.toLowerCase()
    const known = new Map<string, number | null>()
    for (const { target: raw, count } of found) {
      const target = readBulkTarget(raw)
      if (!target || target === home || known.has(target)) continue
      if (!words || target.toLowerCase().includes(words)) known.set(target, count)
    }
    const shown = [...known].slice(offset, offset + limit)
    const names = shown.map(([target]) => target)
    const [times, marks] = [
      await store.measured(tx, s, names),
      new Set(
        (await marketMarks.linkMarks(tx, s)).flatMap((m) => (m.flag === 'important' ? m.domain : [])),
      ),
    ]
    const rows = shown.map(([target, count]) => ({
      ...{ target, count, marked: marks.has(target) },
      at: times.get(target) ?? null,
    }))
    return { total: known.size, rows, measured }
  })
}
