import { z } from 'zod'
import { checkPartOf } from '@crawlfoundry/contracts/agent/backlinks'
import { DomainCheckOrder } from '@crawlfoundry/contracts/agent/market-data'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckPurchase, type CheckOffer } from '@crawlfoundry/contracts/domain-checks'
import { domainChecks, organizations } from '@crawlfoundry/database'
import { workspaceQuery } from '../access.ts'
import { decimal, units } from '../amount.ts'
import { domainCheckService } from '../domain-checks.ts'
import { Fault } from '../fault.ts'
import { organizationReach } from '../organizations.ts'
import { perRow } from './market.ts'
import { usualPayer } from './payer.ts'
import { purchaseSource, shortPrice, type PurchaseCall, type PurchaseDeps } from './source.ts'

// A check of any domain that a program orders for one of its websites. Its limits, budget and
// customer count, the check itself belongs to the organization (docs/domain-checks.md).
const Team = z.object({ team: OrganizationId, access: z.string().nullable() })
// A person approves on a page of the website, whose access was checked with this query. The
// organization has a stamp of its own. SQL asks for the role again with every write.
async function buyer({ db, actor, site }: PurchaseCall) {
  const { team, access } = await workspaceQuery(db, actor, site, Team, async (tx, s) => ({
    team: s.org,
    access:
      actor.kind === 'session' ? ((await organizations.info(tx, s.org))?.accessRevision ?? '') : null,
  }))
  return { team, by: access === null ? actor : { ...actor, expectedAccess: access } }
}
type Buyer = Awaited<ReturnType<typeof buyer>>
const running = ({ db, site }: PurchaseCall, { team, by }: Buyer, domain: string) =>
  db.read(by, async (tx) => {
    await organizationReach(tx, by, team)
    return domainChecks.running(tx, team, { domain, site })
  })
const itemOf = (id: string) => checkPartOf[id as keyof typeof checkPartOf]
const nothing = {
  payer: 'supplier' as const,
  items: [],
  reused: { count: 0, times: [] },
  running: [],
  maximumCents: 0,
  supplierUsd: null,
  availableCents: null,
  blocked: null,
  expiresAt: 0,
  quotes: [],
  needs: [],
  order: null,
}
// Everything asked for is there, or the supplier has nothing more.
const complete = (error: unknown) => {
  if (error instanceof Fault && error.code === 'conflict') return null
  throw error
}
// Too little balance, or a limit that no approval lifts.
const shortOf = ({ quote, payer }: Extract<CheckOffer, { state: 'offer' }>) =>
  quote.affordable ? null : payer === 'wallet' ? ('balance' as const) : ('limit' as const)

export const domainCheck = (deps: PurchaseDeps) => {
  const accounts = deps.checkAccounts ?? (() => undefined)
  return purchaseSource({
    kind: 'backlinks.domain_check',
    input: DomainCheckOrder,
    order: CheckPurchase.extend({ domain: DomainCheckOrder.shape.domain }),
    async offer(call, { domain, modules, check, fresh }) {
      const { db, site } = call
      const who = await buyer(call)
      const payer = usualPayer(db)
      const open = await running(call, who, domain)
      if (open.length) return { ...nothing, payer, running: open }
      const found = await domainCheckService(db, accounts)
        .offered(who.by, who.team, {
          check: { kind: 'links', domain, modules },
          site,
          ...(check !== null && { extends: check }),
          ...(fresh && { fresh }),
        })
        .catch(complete)
      const held = (days: string[]) => ({ count: modules.length, times: days.map(Date.parse) })
      if (!found?.units) return { ...nothing, payer, reused: held(found ? [found.offer.day] : []) }
      const { offer, units: priced } = found
      const { quote, cents, lines } = offer
      if (quote.blocked) throw new Fault('not_configured')
      const own = offer.payer === 'operator' && payer === 'supplier'
      return {
        ...nothing,
        payer: own ? 'supplier' : 'wallet',
        eurPerUsd: priced.eurPerUsd,
        items: lines.map(({ id, rows, cents }) => {
          const [base, row] = priced.parts.find((part) => part.id === id)?.lines ?? []
          return {
            item: itemOf(id),
            quantity: rows,
            unitPrice: own ? shortPrice(row?.unitPrice ?? '0') : perRow(cents, rows),
            fee: own && base ? shortPrice(decimal(units(base.unitPrice) * BigInt(base.quantity))) : null,
            cents,
          }
        }),
        reused: { count: offer.free.length, times: offer.free.map(({ day }) => Date.parse(day)) },
        maximumCents: cents,
        supplierUsd: own ? priced.externalUsd : null,
        availableCents: own ? null : quote.availableCents,
        blocked: shortOf(offer),
        expiresAt: quote.expiresAt,
        quotes: [{ source: 'market', id: quote.id }],
        order: {
          ...{ id: quote.id, maximumCents: quote.maximumCents, priceVersion: quote.priceVersion },
          domain,
        },
      }
    },
    async accept(call, { domain, ...consent }) {
      const who = await buyer(call)
      // Somebody else may have started one since the preview.
      if ((await running(call, who, domain)).length)
        throw new Fault('conflict', { reason: 'already_bought' })
      await domainCheckService(call.db, accounts).buy(who.by, who.team, consent)
    },
  })
}
