import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Day } from '@crawlfoundry/contracts/analytics'
import {
  ConfirmLinkData,
  LinkDataOrders,
  LinkDataQuote,
  LinkDataQuoteRequest,
  LinkPart,
  SupplierFailure,
} from '@crawlfoundry/contracts/data-suppliers'
import {
  LinkData,
  LinkDataQuery,
  SuppliedAnchor,
  type SuppliedFile,
  type SuppliedRow,
  compareSupplied,
  suppliedText,
  SuppliedDomain,
  SuppliedHistory,
  SuppliedLink,
  SuppliedSummary,
} from '@crawlfoundry/contracts/link-report'
import { nextCursor, skipOf } from '@crawlfoundry/contracts/market-insights'
import {
  agentContext,
  backlinks,
  dataSuppliers as store,
  keywordDiscovery,
  modules,
  settings,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault, requireBuyer, workspaceCommand } from './access.ts'
import { decimal, scale, units } from './amount.ts'
import { purchaseRoom } from './keyword-discovery-quote.ts'
import { LeaseLost } from './lease-lost.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents } from './pricing.ts'
import { linkBytes, linkUnits, readLinks, submitLinks } from './providers/link-supplies.ts'
import { limitCode } from './spending.ts'
import type { SupplierJob, SupplierStep } from './supplier-jobs.ts'
import { noteTooLarge } from './supplier-plan.ts'

const Plan = z.object({
  ...LinkDataQuoteRequest.pick({ domain: true, limit: true }).shape,
  binding: store.Binding,
  day: Day,
  requests: LinkDataQuote.shape.parts,
  maximumUnits: z.int().positive(),
})
const Progress = z.object({
  asked: z.int().default(0),
  delivered: z.int().default(0),
  reason: SupplierFailure.nullable().default(null),
  tooLarge: z.boolean().default(false),
})

export function supplierLinks(task: keywordDiscovery.Claimed): SupplierJob {
  const { binding, requests, domain, day, limit, maximumUnits } = Plan.parse(task.plan)
  const prices = requests.map(({ part }) => linkUnits(part, limit))
  if (prices.reduce((sum, price) => sum + price, 0) !== maximumUnits)
    throw new Error('Invalid backlink purchase maximum')
  return {
    binding,
    units: prices,
    answerBytes: linkBytes,
    prepare(work, lease) {
      const steps = new Map<number, SupplierStep>()
      let delivered = task.found
      for (const [step, { part }] of requests.entries()) {
        const request = { domain, day, limit, part }
        steps.set(step, {
          count: 1,
          units: linkUnits(part, limit),
          submit: async (send, key) =>
            noteTooLarge(work, task, lease, delivered, await submitLinks(send, key, request)),
          async save(tx, held, answer) {
            const read = readLinks(request, answer)
            if (!read) return { delivered, missing: 1 }
            const { rows, skipped } = read
            for (let offset = 0; offset < Math.max(1, rows.length); offset += 250) {
              if (!(await keywordDiscovery.beat(tx, task.id, held, {}, delivered))) throw new LeaseLost()
              await backlinks.saveSupplierLinks(tx, task, held, step, offset, rows, skipped)
            }
            return { delivered: ++delivered, missing: 0 }
          },
        })
      }
      return Promise.resolve({ steps, failed: false })
    },
  }
}

function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}

export function linkDataService(db: Database) {
  function quote(actor: Principal, site: WorkspaceId, raw: unknown) {
    const { domain, parts, limit } = LinkDataQuoteRequest.parse(raw)
    return moduleCommand('keywords', db, session(actor), site, async (tx, s) => {
      await modules.ensure(tx, s, 'backlinks')
      const terms = await store.offer(tx, s)
      if (!terms)
        throw new Fault((await settings.preferences(tx, s)).canBuy ? 'not_configured' : 'forbidden')
      if (!(await keywordDiscovery.takeUsage(tx, s, 20, 'quote')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      await requireMarketService(db, tx)
      const { binding, epoch } = terms
      const { priceVersion, eurPer1000Units } = binding
      const requests = parts.map((part) => ({ part, units: linkUnits(part, limit) }))
      const maximumUnits = requests.reduce((sum, item) => sum + item.units, 0)
      const maximumCents = ceilingCents(
        decimal(units(eurPer1000Units) * BigInt(maximumUnits), scale * 1000n),
      )
      const id = randomUUID()
      const now = Date.now()
      const expiresAt = Math.min(now + 10 * 60000, binding.validUntil)
      const plan = {
        meter: 'seranking',
        channel: 'selfhost',
        epoch,
        binding,
        priceVersion,
        domain,
        limit,
        requests,
        maximumUnits,
        day: new Date(now).toISOString().slice(0, 10),
      }
      await keywordDiscovery.insertTask(
        tx,
        s,
        {
          id,
          run: null,
          kind: 'supplier_links',
          plan,
          maximumCents,
          expiresAt,
        },
        now,
      )
      const { budget, limit: cap, blocked: full } = await purchaseRoom(tx, s, maximumCents)
      return LinkDataQuote.parse({
        id,
        supplier: 'seranking',
        domain,
        limit,
        parts: requests,
        units: maximumUnits,
        eurPer1000Units,
        maximumCents,
        priceVersion,
        expiresAt,
        purchase: { limit: cap },
        blocked: full ? 'limit' : null,
        remainingCents: budget.remainingCents,
      })
    })
  }

  function confirm(actor: Principal, site: WorkspaceId, key: string, raw: unknown) {
    requireBuyer(session(actor))
    const { id, maximumCents, priceVersion } = ConfirmLinkData.parse(raw)
    return workspaceCommand(db, actor, site, async (tx, s, queue) => {
      await modules.ensure(tx, s, 'keywords')
      await modules.ensure(tx, s, 'backlinks')
      const task = await keywordDiscovery.task(tx, s.site, id)
      if (task?.kind !== 'supplier_links') throw new Fault('not_found')
      if (task.state === 'quoted') await requireMarketService(db, tx)
      const decision = await keywordDiscovery.admit(
        tx,
        s,
        id,
        z.uuid().parse(key),
        maximumCents,
        priceVersion,
      )
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault(await limitCode(tx, maximumCents))
      if (decision === 'channel') throw new Fault('conflict', { reason: 'sale_closed' })
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok')
        await keywordDiscovery.enqueue(tx, queue, { id, workspaceId: s.site, organizationId: s.org })
      return { id }
    })
  }

  function list(actor: Principal, site: WorkspaceId) {
    return moduleQuery(
      ['keywords', 'backlinks'],
      db,
      session(actor),
      site,
      LinkDataOrders,
      async (tx, s) => {
        const rows = await keywordDiscovery.recent(tx, s, ['supplier_links'], Date.now() - 30 * 86400000)
        return LinkDataOrders.parse({
          items: rows.map((row) => {
            const { domain, limit, requests } = Plan.parse(row.plan)
            const { tooLarge, ...progress } = Progress.parse(row.progress)
            return {
              id: row.id,
              supplier: 'seranking',
              state: row.state,
              domain,
              limit,
              parts: requests.map(({ part }) => part),
              ...progress,
              reason: tooLarge ? 'too_large' : progress.reason,
              maximumCents: row.maximum_cents,
              chargedCents: row.charged_cents,
              heldCents: row.held_cents,
              acceptedAt: row.accepted_at,
              finishedAt: row.finished_at,
            }
          }),
        })
      },
    )
  }

  const read = (actor: Principal, site: WorkspaceId, raw: unknown) => load(session(actor), site, raw)
  // For programs. withheld: parts that exist but stay in the app.
  async function shared(actor: Principal, site: WorkspaceId, raw: unknown) {
    const data = await load(actor, site, raw)
    const withheld = await moduleQuery('backlinks', db, actor, site, LinkPart.array(), async (tx, s) =>
      LinkPart.array().parse(await agentContext.withheldParts(tx, s, 'marketLinks', data)),
    )
    return { data, withheld }
  }
  function load(actor: Principal, site: WorkspaceId, raw: unknown, file?: SuppliedFile['part']) {
    const { domain, limit, cursor } = LinkDataQuery.parse(raw)
    const skip = skipOf(cursor)
    return moduleQuery('backlinks', db, actor, site, LinkData, async (tx, s) => {
      if (file) {
        if (actor.kind === 'session') {
          if (!(await backlinks.directLinkExport(tx))) throw new Fault('forbidden')
        } else if ((await agentContext.withheldParts(tx, s, 'marketLinks', { domain })).includes(file))
          throw new Fault('not_shared')
      }
      const missing: LinkPart[] = []
      const page = async <T extends z.ZodType>(part: LinkPart, schema: T) => {
        if (file && file !== part) return null
        const offset = part === 'summary' ? 0 : skip
        const saved = await backlinks.supplierPage(tx, s, domain, part, schema, offset, limit)
        if (!saved) {
          missing.push(part)
          return null
        }
        return { ...saved, nextCursor: nextCursor(offset, saved.rows.length, saved.total) }
      }
      const totals = await page('summary', SuppliedSummary)
      const links = await page('links', SuppliedLink)
      if (links && !file) {
        const matches = await backlinks.alsoFirst(tx, s, domain, links.rows)
        for (const [index, link] of links.rows.entries()) if (matches.has(index)) link.alsoFirst = true
      }
      return {
        domain,
        supplier: 'seranking' as const,
        summary: totals?.rows[0] ? { ...totals.rows[0], observedAt: totals.observedAt } : null,
        links,
        domains: await page('domains', SuppliedDomain),
        anchors: await page('anchors', SuppliedAnchor),
        history: await page('history', SuppliedHistory),
        missing,
      }
    })
  }
  async function file(actor: Principal, site: WorkspaceId, filter: SuppliedFile) {
    const { domain, part, search, descending = true, sort } = filter
    if (
      (sort === 'rank' && part !== 'links') ||
      (sort === 'links' && part !== 'domains' && part !== 'anchors') ||
      (sort === 'first' && part !== 'links' && part !== 'domains') ||
      (filter.descending !== undefined && !sort)
    )
      throw new Fault('invalid_request')
    let listId = filter.listId
    let total: number | undefined
    let cursor: string | null = null
    const rows: SuppliedRow[] = []
    do {
      const data: LinkData = await load(
        actor,
        site,
        { domain, limit: 500, ...(cursor && { cursor }) },
        part,
      )
      const batch = data[part]
      if (!batch) throw new Fault(listId ? 'conflict' : 'not_found')
      listId ??= batch.listId
      total ??= batch.total
      if (
        batch.listId !== listId ||
        batch.total !== total ||
        batch.rows.length !== Math.min(500, total - rows.length)
      )
        throw new Fault('conflict')
      rows.push(...batch.rows)
      cursor = batch.nextCursor
    } while (cursor)
    if (rows.length !== total) throw new Fault('conflict')
    const needle = search?.toLowerCase()
    const found = needle ? rows.filter((row) => suppliedText(row).toLowerCase().includes(needle)) : rows
    if (!sort) return { rows: found, listId }
    const key = (row: SuppliedRow) => {
      if (sort === 'first' && 'firstSeen' in row) return row.firstSeen ?? ''
      if (sort === 'rank' && 'inlink_rank' in row) return row.inlink_rank ?? -1
      if (sort === 'links' && 'backlinks' in row) return row.backlinks
      return suppliedText(row)
    }
    found.sort((a, b) => compareSupplied(key(a), key(b), descending))
    return { rows: found, listId }
  }
  return { quote, confirm, list, read, shared, file }
}
