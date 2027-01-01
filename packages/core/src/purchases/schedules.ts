import { z } from 'zod'
import { ScheduleId } from '@crawlfoundry/contracts/automation'
import { SchedulePreviewInput, type SchedulePreview } from '@crawlfoundry/contracts/schedules'
import { agentPurchases, type Scope, type Tx } from '@crawlfoundry/database'
import { workspaceCommand, workspaceQuery } from '../access.ts'
import { automationService, type PriceLookups } from '../automation.ts'
import { linkEstimate } from '../automation-links.ts'
import { addDaysYmd, scheduleEndsAt, toIsoDate, zonedParts } from '../automation-schedule.ts'
import { Fault } from '../fault.ts'
import { rateScope } from '../keyword-quote.ts'
import { expectedRunCents, isPaid, kindOf, monthlyRuns } from '../schedule-draft.ts'
import { scheduleService } from '../schedules.ts'
import { purchaseSource, type Offered, type PurchaseCall, type PurchaseDeps } from './source.ts'

type Input = z.output<typeof SchedulePreviewInput>
const refuse = (path: string, issue: string) =>
  new Fault('invalid_request', { fields: [{ path, issue }] })

// Without an end a schedule runs for a year, longer than any budget. A new one of a
// connection therefore ends with its budget, unless the program names another day.
export async function endWithBudget({ db, actor, site }: PurchaseCall, input: Input): Promise<Input> {
  const { tool, rhythm = {} } = input
  if (!tool || !isPaid(kindOf[tool]) || rhythm.endDate || rhythm.frequency === 'once') return input
  const left = await workspaceCommand(db, actor, site, (tx) => agentPurchases.leftHere(tx, site))
  if (!left) return input
  const { year, month, day } = zonedParts(left.endsAt, rhythm.timezone ?? 'Europe/Berlin')
  const last = addDaysYmd({ year, month, day }, -1)
  const endDate = toIsoDate(last.year, last.month, last.day)
  return endDate < (rhythm.startDate ?? new Date().toISOString().slice(0, 10))
    ? input
    : { ...input, rhythm: { ...rhythm, endDate } }
}

// What the budget of the connection has per period beside its other schedules, at the price
// they expect. Null without a budget.
export async function besideOthers({ db, actor, site }: PurchaseCall, except: ScheduleId | null) {
  const found = await workspaceCommand(db, actor, site, (tx) =>
    agentPurchases.plansMonth(tx, site, except),
  )
  if (!found) return null
  const othersCents = found.plans.reduce((sum, { rhythm, perRunCents, perMonthCents }) => {
    const usual = perRunCents * monthlyRuns(rhythm)
    return sum + Math.min(usual, perMonthCents ?? usual)
  }, 0)
  return { othersCents, leftCents: Math.max(0, found.perPeriodCents - othersCents) }
}

// Whose data the runs bring. Example data and answers of AI systems need no agreement.
async function needs(tx: Tx, scope: Scope, config: SchedulePreview['scope'], look: PriceLookups) {
  const need = (product: string, account: string) => [{ supplier: 'dataforseo', product, account }]
  if (config?.kind === 'tracking' || config?.kind === 'metrics') {
    const rates = look.getRates?.(scope)
    const product = config.kind === 'metrics' ? 'keywordMetrics' : 'organic'
    return rates && !rates.simulated ? need(product, rateScope(rates)) : []
  }
  if (config?.kind === 'links') {
    const plan = (await linkEstimate(tx, scope, look.getMarket))?.[0]
    return plan && !plan.simulated ? need('marketLinks', plan.scope) : []
  }
  if (config?.kind !== 'visibility') return []
  const found = await look.getVisibility?.(tx, scope, config.providers)
  return found?.needs ?? []
}

// Everything that repeats and costs: one confirmation for all runs until the end.
export const scheduledRuns = ({ schedules: look = {} }: PurchaseDeps) =>
  purchaseSource({
    kind: 'automation.schedule',
    input: SchedulePreviewInput,
    order: z.strictObject({ previewId: z.uuid(), scheduleId: ScheduleId.nullable() }),
    prepare: endWithBudget,
    async offer({ db, actor, site }, input) {
      const shown = await service(db, look).preview(actor, site, input)
      const { previewId, problems, limits, expected, rhythm, runs, scheduleId } = shown
      // Local grids and data of domains go on in their own area.
      if (!rhythm) throw refuse('scheduleId', 'not_supported')
      if (!shown.paidFrom) throw refuse('tool', 'not_supported')
      if (problems.includes('no_price')) throw new Fault('not_configured')
      if (problems.includes('below_expected')) throw refuse('limits', 'too_small')
      const poor = problems.includes('balance')
      const needed = await workspaceQuery(
        db,
        actor,
        site,
        z.custom<Offered<unknown>['needs']>(),
        (tx, scope) => needs(tx, scope, shown.scope, look),
      )
      const maximumCents = limits.totalCents ?? 0
      const endsAt = scheduleEndsAt(rhythm)
      const times = runs ?? 1
      const each = expectedRunCents(expected.perRunCents, expected.lines)
      return {
        payer: shown.paidFrom,
        items:
          previewId || poor
            ? [
                {
                  item: 'scheduled_run',
                  quantity: Math.max(1, times),
                  unitPrice: (each / 100).toFixed(2),
                  fee: null,
                  cents: Math.min(maximumCents, each * times),
                },
              ]
            : [],
        reused: { count: expected.reusedItems, times: [] },
        running: [],
        maximumCents,
        expectedCents: Math.min(maximumCents, each * times),
        supplierUsd: null,
        availableCents: shown.availableCents,
        blocked: poor ? 'balance' : null,
        expiresAt: shown.expiresAt ?? 0,
        quotes: [],
        needs: needed,
        ...(endsAt !== null && {
          plan: {
            perRunCents: limits.perRunCents ?? 0,
            perMonthCents: limits.perMonthCents ?? 0,
            totalCents: maximumCents,
            endsAt,
          } as agentPurchases.PurchasePlan,
        }),
        // Without a preview nothing costs more than before. schedules_save changes it directly.
        order: previewId && endsAt !== null ? { previewId, scheduleId } : null,
      }
    },
    async accept({ db, actor, site }, { previewId }) {
      await service(db, look).save(actor, site, { previewId })
    },
  })
function service(db: PurchaseCall['db'], look: PriceLookups) {
  const { getRates, getMarket, getVisibility } = look
  const automation = automationService(db, getRates, undefined, getMarket, getVisibility)
  return scheduleService(db, { automation, ...look })
}
