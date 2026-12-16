import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { ConfirmOrder, KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import {
  campaignBudget,
  CampaignCommand,
  EditCampaign,
  ScheduleRankings,
  type Cadence,
  type RankCampaign,
} from '@crawlfoundry/contracts/rank-campaigns'

export function campaignIssue(rows: KeywordRow[], quote: KeywordQuote) {
  const first = rows[0]
  if (
    !first ||
    quote.kind !== 'tracking' ||
    !quote.fresh ||
    !quote.depth ||
    quote.items.length !== rows.length ||
    !rows.every(
      (row) =>
        row.tracked && quote.items.some((item) => item.id === row.id && item.version === row.version),
    )
  )
    return 'rcSelection'
  if (rows.some((row) => row.location !== null || !sameMarket(first, row))) return 'rcMarket'
  if (quote.items.some((item) => item.pending || item.id !== item.unit)) return 'rcPending'
  return null
}

function consent(terms: Omit<ConfirmOrder, 'confirmed'>, runs: number) {
  const { id, priceVersion, maximumCents, externalUsd } = terms
  if (!Number.isSafeInteger(maximumCents * runs)) return null
  return {
    offer: { id, priceVersion, maximumCents, externalUsd, confirmed: true },
    ...campaignBudget(terms, runs),
    confirmed: true,
  }
}

export type Schedule = { title: string; cadence: Cadence; runs: string; start: string | null }

export function scheduleCommand(
  quote: KeywordQuote,
  validUntil: number,
  fields: Schedule,
  now: number,
):
  | ScheduleRankings
  | 'rcRunsInvalid'
  | 'rcStartInvalid'
  | 'rcNameInvalid'
  | 'rcBudgetInvalid'
  | 'koExpired' {
  if (quote.expiresAt <= now || validUntil <= now) return 'koExpired'
  if (!ScheduleRankings.shape.title.safeParse(fields.title).success) return 'rcNameInvalid'
  const runs = Number(fields.runs)
  if (!/^[1-9]\d{0,2}$/.test(fields.runs) || runs > 366) return 'rcRunsInvalid'
  // datetime-local supplies wall-clock fields. Interpret them as UTC on every device.
  const firstAt = fields.start === null ? null : Date.parse(fields.start + 'Z')
  if (
    firstAt !== null &&
    (!Number.isFinite(firstAt) ||
      firstAt <= now ||
      firstAt > now + 90 * 86400000 ||
      firstAt >= validUntil)
  )
    return 'rcStartInvalid'
  const result = ScheduleRankings.safeParse({
    action: 'schedule',
    targets: quote.items.map(({ id, version }) => ({ id, version })),
    title: fields.title,
    cadence: fields.cadence,
    firstAt,
    ...consent(quote, runs),
  })
  return result.success ? result.data : 'rcBudgetInvalid'
}

export function resumeCommand(campaign: RankCampaign, now: number) {
  if (
    !campaign.canResume ||
    !campaign.resumeAt ||
    campaign.resumeAt <= now ||
    campaign.resumeAt >= campaign.validUntil ||
    campaign.admitted >= campaign.maximumRuns
  )
    return null
  const { id, version, maximumRuns } = campaign
  const result = CampaignCommand.safeParse({
    action: 'resume',
    resumeAt: campaign.resumeAt,
    id,
    version,
    ...consent(campaign, maximumRuns),
  })
  return result.success && result.data.action === 'resume' ? result.data : null
}

export function sameCampaignOrder(campaign: RankCampaign, order: KeywordOrder, organization: string) {
  return (
    order.workspaceId === campaign.workspaceId &&
    order.organizationId === organization &&
    order.kind === 'tracking' &&
    order.depth === campaign.depth &&
    order.channel === campaign.channel &&
    order.simulated === campaign.simulated &&
    order.priceVersion === campaign.priceVersion &&
    order.cached === 0
  )
}

// The offer prices the complete new selection. Only a new paid lookup needs
// consent. The binding total covers the checks that are not yet admitted.
export function editCommand(
  campaign: RankCampaign,
  quote: KeywordQuote,
  confirmed: boolean,
  now: number,
) {
  const runs = campaign.maximumRuns - campaign.admitted
  const added = quote.items.some((item) => !campaign.keywords.includes(item.id))
  if (
    quote.expiresAt <= now ||
    runs < 1 ||
    quote.kind !== 'tracking' ||
    !quote.fresh ||
    quote.depth !== campaign.depth ||
    quote.priceVersion !== campaign.priceVersion ||
    quote.channel !== campaign.channel ||
    quote.simulated !== campaign.simulated ||
    quote.items.some((item) => item.pending || item.unit !== item.id) ||
    (added && !confirmed) ||
    (!added &&
      (quote.maximumCents > campaign.maximumCents ||
        Number(quote.externalUsd ?? 0) > Number(campaign.externalUsd ?? 0)))
  )
    return null
  const { id, priceVersion, maximumCents, externalUsd } = quote
  if (!Number.isSafeInteger(maximumCents * runs)) return null
  const result = EditCampaign.safeParse({
    action: 'edit',
    id: campaign.id,
    version: campaign.version,
    targets: quote.items.map((item) => ({ id: item.id, version: item.version })),
    offer: { id, priceVersion, maximumCents, externalUsd },
    confirmed: added,
    ...campaignBudget(quote, runs),
  })
  return result.success ? result.data : null
}

export function matchesSchedule(
  campaign: RankCampaign,
  command: ScheduleRankings,
  rows: KeywordRow[],
  quote: KeywordQuote,
) {
  const first = rows[0]
  return (
    !!first &&
    campaign.id === quote.id &&
    campaign.title === command.title &&
    campaign.cadence === command.cadence &&
    campaign.maximumRuns === command.maximumRuns &&
    (command.firstAt === null || campaign.firstAt === command.firstAt) &&
    campaign.maximumCents === quote.maximumCents &&
    campaign.externalUsd === quote.externalUsd &&
    campaign.priceVersion === quote.priceVersion &&
    campaign.depth === quote.depth &&
    campaign.channel === quote.channel &&
    campaign.simulated === quote.simulated &&
    sameMarket(campaign.market, first) &&
    rows.length === campaign.keywords.length &&
    rows.every((row) => campaign.keywords.includes(row.id))
  )
}

function decimalTotal(terms: { value: string; factor: number }[]) {
  const scale = Math.max(0, ...terms.map(({ value }) => (value.split('.')[1] ?? '').length))
  const total = terms.reduce((sum, { value, factor }) => {
    const [whole = '0', fraction = ''] = value.split('.')
    return sum + BigInt(whole + fraction.padEnd(scale, '0')) * BigInt(factor)
  }, 0n)
  const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, '0')
  const boundary = digits.length - scale
  const rest = digits.slice(boundary).replace(/0+$/, '')
  return { negative: total < 0n, value: digits.slice(0, boundary) + (rest ? '.' + rest : '') }
}

// Admitted checks keep their own maximum. The new price applies to the rest.
export function editTotals(
  campaign: RankCampaign,
  quote: Pick<KeywordQuote, 'maximumCents' | 'externalUsd'>,
  runs: { order: Pick<KeywordOrder, 'maximumCents' | 'externalUsd'> }[],
) {
  const external = campaign.externalUsd !== null && quote.externalUsd !== null
  const amount = (terms: { maximumCents: number; externalUsd?: string | null | undefined }) =>
    external ? (terms.externalUsd ?? '0') : String(terms.maximumCents)
  const remaining = campaign.maximumRuns - campaign.admitted
  return {
    external,
    extra: decimalTotal([
      { value: amount(quote), factor: 1 },
      { value: amount(campaign), factor: -1 },
    ]),
    overall: decimalTotal([
      ...runs.map(({ order }) => ({ value: amount(order), factor: 1 })),
      { value: amount(quote), factor: remaining },
    ]).value,
  }
}
