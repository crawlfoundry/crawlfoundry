import { z } from 'zod'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckWish } from '@crawlfoundry/contracts/agent/ai-visibility'
import { AiEngine } from '@crawlfoundry/contracts/ai-tools'
import { CheckPurchase, placeKey, type CheckOffer } from '@crawlfoundry/contracts/domain-checks'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { organizations, visibilityQuestions } from '@crawlfoundry/database'
import { workspaceQuery } from '../access.ts'
import { aiScope, aiSteps } from '../ai-check-plan.ts'
import { decimal, eurOfUsd, scale, units } from '../amount.ts'
import { domainCheckService } from '../domain-checks.ts'
import { Fault } from '../fault.ts'
import { organizationReach } from '../organizations.ts'
import { markupPercent } from '../wallet-purchase.ts'
import { purchaseSource, shortPrice, type PurchaseCall, type PurchaseDeps } from './source.ts'

// The check belongs to the organization, its question to this website (docs/domain-checks.md).
const Team = z.object({ team: OrganizationId, access: z.string().nullable() })
// A person approves on a page of the website. The organization has an access stamp of its own.
async function buyer({ db, actor, site }: PurchaseCall) {
  const { team, access } = await workspaceQuery(db, actor, site, Team, async (tx, s) => ({
    team: s.org,
    access:
      actor.kind === 'session' ? ((await organizations.info(tx, s.org))?.accessRevision ?? '') : null,
  }))
  return { team, by: access === null ? actor : { ...actor, expectedAccess: access } }
}
function shortOf({ quote, payer, cents }: Extract<CheckOffer, { state: 'offer' }>, room: number | null) {
  if (room !== null && room < cents) return 'limit'
  if (quote.affordable) return null
  return payer === 'wallet' ? 'balance' : 'limit'
}
const Question = CheckWish.omit({ fresh: true })
function subject({ check, place }: z.infer<typeof Question>, site: string) {
  const scope = aiScope(check, aiSteps(check, place, 'price'))
  return { domain: check.domain, market: placeKey(place), scope, site }
}
// The lines carry the names that saved questions use for the same assistants.
const providers = {
  ...{ chatgpt: 'openai', gemini: 'gemini', perplexity: 'perplexity', claude: 'anthropic' },
  ...{ aiMode: 'google_ai_mode', aiOverview: 'google_ai_overview' },
} as const satisfies Record<AiEngine, VisibilityProvider>

export const questionCheck = ({ checkAccounts = () => undefined }: PurchaseDeps) =>
  purchaseSource({
    kind: 'ai_visibility.check',
    input: CheckWish,
    order: CheckPurchase.extend({ asked: Question.optional() }),
    async offer(call, { fresh, ...asked }) {
      const { db, site } = call
      const { team, by } = await buyer(call)
      const base = {
        ...{ payer: db.serviceMode === 'cloud' ? ('wallet' as const) : ('supplier' as const) },
        ...{ items: [], maximumCents: 0, supplierUsd: null, availableCents: null, blocked: null },
        ...{ reused: { count: 0, times: [] }, running: [], quotes: [], needs: [], order: null },
        expiresAt: 0,
      }
      const { running, room } = await db.read(by, async (tx) => {
        await organizationReach(tx, by, team)
        return {
          running: await visibilityQuestions.checksRunning(tx, team, subject(asked, site)),
          room: await visibilityQuestions.checkRoom(tx, team, site),
        }
      })
      if (running.length) return { ...base, running }
      const { offer, units: price } = await domainCheckService(db, checkAccounts).offered(by, team, {
        ...{ ...asked, site },
        ...(fresh && { fresh }),
      })
      if (offer.state === 'current' || !price)
        return {
          ...base,
          reused: {
            count: asked.check.engines.length,
            times: offer.state === 'current' ? [Date.parse(offer.day)] : [],
          },
        }
      const { quote, cents } = offer
      if (quote.blocked) throw new Fault('not_configured')
      const own = offer.payer !== 'wallet'
      const each = (id: string) => {
        const lines = price.parts.find((part) => part.id === id)?.lines ?? []
        const usd = decimal(lines.reduce((sum, line) => sum + units(line.unitPrice), 0n))
        if (own) return shortPrice(usd)
        const euros = units(eurOfUsd(usd, price.eurPerUsd))
        return shortPrice(decimal(euros * BigInt(100 + markupPercent.cloud), scale * 100n))
      }
      return {
        ...base,
        ...{ payer: own ? ('supplier' as const) : ('wallet' as const), eurPerUsd: price.eurPerUsd },
        items: offer.lines.map(({ id, cents }) => ({
          ...{
            item: 'answers_' + providers[AiEngine.parse(id)],
            quantity: 1,
            unitPrice: each(id),
            fee: null,
            cents,
          },
        })),
        maximumCents: cents,
        supplierUsd: own ? price.externalUsd : null,
        availableCents: own ? null : quote.availableCents,
        blocked: shortOf(offer, room),
        expiresAt: quote.expiresAt,
        quotes: [{ source: 'visibility', id: quote.id }],
        order: {
          asked,
          ...{ id: quote.id, maximumCents: quote.maximumCents, priceVersion: quote.priceVersion },
        },
      }
    },
    async accept(call, { asked, ...consent }) {
      const { team, by } = await buyer(call)
      if (asked) {
        const running = await call.db.read(by, async (tx) => {
          await organizationReach(tx, by, team)
          return visibilityQuestions.checksRunning(tx, team, subject(asked, call.site))
        })
        if (running.length) throw new Fault('conflict', { reason: 'already_bought' })
      }
      await domainCheckService(call.db, checkAccounts).buy(by, team, consent)
    },
  })
