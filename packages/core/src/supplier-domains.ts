import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ConfirmDomainData,
  DomainDataOrders,
  DomainDataQuery,
  DomainDataQuote,
  DomainDataQuoteRequest,
  type DomainPart,
} from '@crawlfoundry/contracts/data-suppliers'
import { isFresh } from '@crawlfoundry/contracts/domain-profile'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  dataSuppliers as store,
  domainProfile,
  keywordDiscovery,
  modules,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, requireBuyer, workspaceCommand } from './access.ts'
import { decimal, scale, units } from './amount.ts'
import { purchaseRoom } from './keyword-discovery-quote.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents } from './pricing.ts'
import { domainBytes, domainUnits, readDomain, submitDomain } from './providers/domain-supplies.ts'
import { limitCode } from './spending.ts'
import type { SupplierJob, SupplierStep } from './supplier-jobs.ts'
import { noteTooLarge } from './supplier-plan.ts'

const Plan = DomainDataQuery.extend({
  binding: store.Binding,
  requests: DomainDataQuoteRequest.shape.parts,
  maximumUnits: z.int().positive(),
})
  .strip()
  .refine((p) => p.maximumUnits === p.requests.length * domainUnits)

export function domainJob(task: keywordDiscovery.Claimed): SupplierJob {
  const plan = Plan.parse(task.plan)
  return {
    binding: plan.binding,
    units: plan.requests.map(() => domainUnits),
    answerBytes: domainBytes,
    prepare(work, lease) {
      let delivered = task.found
      const steps = new Map<number, SupplierStep>()
      for (const [step, part] of plan.requests.entries()) {
        steps.set(step, {
          count: 1,
          units: domainUnits,
          async submit(send, key) {
            const answer = await submitDomain(send, key, plan, part)
            return noteTooLarge(work, task, lease, delivered, answer)
          },
          async save(tx, held, answer) {
            const read = readDomain(part, answer)
            delivered = await domainProfile.supplied.save(tx, task, held, step, part, read)
            return { delivered, missing: read === null ? 1 : 0 }
          },
        })
      }
      return Promise.resolve({ steps, failed: false })
    },
  }
}

const profilePart = {
  overview: 'totals',
  keywords: 'ranked',
  competitors: 'rivals',
  history: 'history',
} as const
const day = (at: number) => new Date(at).toISOString().slice(0, 10)

async function current(
  tx: Tx,
  s: Scope,
  target: z.infer<typeof DomainDataQuery>,
  except: string | null,
) {
  const pending = await domainProfile.supplied.pending(tx, s, target, except)
  const rows = await domainProfile.supplied.readings(tx, s, target)
  const own = marketDomain(s.domain) === target.domain
  const today = day(Date.now())
  return (part: DomainPart) => {
    const row = rows.get(part)
    if (pending.has(part)) throw new Fault('conflict')
    return row && isFresh(profilePart[part], own, day(row.observedAt), today)
  }
}

function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}

export function supplierDomainService(db: Database) {
  function quote(actor: Principal, site: WorkspaceId, raw: unknown) {
    const { domain, market, parts: wanted } = DomainDataQuoteRequest.parse(raw)
    return moduleCommand('keywords', db, session(actor), site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
      const target = { domain, market }
      const fresh = await current(tx, s, target, null)
      const parts = wanted.map((part) => ({ part, units: fresh(part) ? 0 : domainUnits }))
      const requests = parts.filter((p) => p.units).map((p) => p.part)
      if (!requests.length)
        return DomainDataQuote.parse({
          ...target,
          ...{ parts, second: null, maximumCents: 0, blocked: null, remainingCents: null },
        })
      const terms = await store.offer(tx, s)
      if (!terms) throw new Fault('not_configured')
      if (!(await keywordDiscovery.takeUsage(tx, s, 20, 'quote')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      await requireMarketService(db, tx)
      const { binding, epoch } = terms
      const { priceVersion, eurPer1000Units } = binding
      const maximumUnits = requests.length * domainUnits
      const maximumCents = ceilingCents(
        decimal(units(eurPer1000Units) * BigInt(maximumUnits), scale * 1000n),
      )
      const id = randomUUID()
      const now = Date.now()
      const expiresAt = Math.min(now + 600000, binding.validUntil)
      const plan = {
        ...target,
        meter: 'seranking',
        channel: 'selfhost',
        epoch,
        binding,
        priceVersion,
        requests,
        maximumUnits,
      }
      await keywordDiscovery.insertTask(
        tx,
        s,
        {
          id,
          run: null,
          kind: 'supplier_domain',
          plan,
          maximumCents,
          expiresAt,
        },
        now,
      )
      const { budget, limit: cap, blocked: full } = await purchaseRoom(tx, s, maximumCents)
      return DomainDataQuote.parse({
        ...target,
        parts,
        maximumCents,
        limit: cap,
        blocked: full ? 'limit' : null,
        remainingCents: budget.remainingCents,
        second: {
          id,
          supplier: 'seranking',
          units: maximumUnits,
          eurPer1000Units,
          maximumCents,
          priceVersion,
          expiresAt,
        },
      })
    })
  }

  async function confirm(actor: Principal, site: WorkspaceId, key: string, raw: unknown) {
    requireBuyer(session(actor))
    const { id, priceVersion, maximumCents } = ConfirmDomainData.parse(raw)
    const idem = z.uuid().parse(key)
    return workspaceCommand(db, actor, site, async (tx, s, queue) => {
      await modules.ensure(tx, s, 'keywords')
      const task = await keywordDiscovery.task(tx, s.site, id)
      if (task?.kind !== 'supplier_domain') throw new Fault('not_found')
      if (task.state === 'quoted') await requireMarketService(db, tx)
      const decision = await keywordDiscovery.admit(tx, s, id, idem, maximumCents, priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault(await limitCode(tx, maximumCents))
      if (decision === 'channel') throw new Fault('conflict', { reason: 'sale_closed' })
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok') {
        const plan = Plan.parse(task.plan)
        if (plan.requests.some(await current(tx, s, plan, id))) throw new Fault('conflict')
        await keywordDiscovery.enqueue(tx, queue, { id, workspaceId: s.site, organizationId: s.org })
      }
      return { id }
    })
  }

  function list(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, session(actor), site, DomainDataOrders, async (tx, s) => {
      const rows = await keywordDiscovery.recent(tx, s, ['supplier_domain'], Date.now() - 30 * 86400000)
      return DomainDataOrders.parse({
        items: rows.map((row) => {
          const { domain, market, requests } = Plan.parse(row.plan)
          return {
            id: row.id,
            supplier: 'seranking',
            state: row.state,
            domain,
            market,
            parts: requests,
            asked: row.progress.asked ?? 0,
            delivered: row.found,
            reason: row.progress.tooLarge === true ? 'too_large' : (row.progress.reason ?? null),
            maximumCents: row.maximum_cents,
            chargedCents: row.charged_cents,
            heldCents: row.held_cents,
            acceptedAt: row.accepted_at,
            finishedAt: row.finished_at,
            canCancel: row.can_cancel,
          }
        }),
      })
    })
  }
  return { quote, confirm, list }
}
