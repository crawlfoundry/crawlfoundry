import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import type { Tally } from '@crawlfoundry/contracts/agent/ai-visibility'
import type { Market } from '@crawlfoundry/contracts/keywords'
import {
  isAppProvider,
  type AnswerOrigin,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import type { ResultCell } from '@crawlfoundry/contracts/visibility-export'
import type { AnswerPeriod, VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { addresses, Fault, withheldAnswers } from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { homeOf, spanOf } from './measuring.ts'
import { reach } from './paging.ts'
import type { Call } from './registry.ts'

// What every answer about AI visibility repeats.
export const { aiTracking: link, aiPrompts: promptLink, aiCitations: citationLink } = addresses.sitePaths

export const share = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : null)
type Counted = Pick<Tally, 'answers' | 'mentioned' | 'cited'>
export const tallied = ({ answers, mentioned, cited }: Counted): Tally => ({
  ...{ answers, mentioned, cited },
  ...{ mentionedPercent: share(mentioned, answers), citedPercent: share(cited, answers) },
})
export const compared = (found: VisibilitySummary['comparison']) => ({
  state: found.state,
  coveragePercent: 'coverage' in found ? found.coverage : null,
})
type Cell = Pick<ResultCell, 'id' | 'mentioned' | 'cited' | 'mentionRank'>
export const cellOf = ({ id, mentioned, cited, mentionRank }: Cell) => ({
  ...{ answerId: id, mentioned, cited, rank: mentionRank ?? null },
})
export const measured = (rows: readonly { observedAt: number }[]) =>
  rows.length ? Math.max(...rows.map(({ observedAt }) => observedAt)) : null
export const at = (time: number) => ({ measuredAt: instant(time) })

type Asked = Parameters<typeof spanOf>[1] & {
  origin?: AnswerOrigin | undefined
  brand?: string | undefined
  market?: Market['market'] | undefined
  language?: Market['language'] | undefined
}
// The words of the tools as the query of the views in the app.
export async function selection(call: Call, input: Asked) {
  const { origin, brand } = input
  const span = spanOf(call, input, '3m', reach.window)
  if (!brand && (input.market ?? input.language)) throw wrong('brand', 'required')
  const home = brand ? await homeOf(call) : undefined
  const { market = home?.market, language = home?.language } = input
  if (brand && !market) throw wrong('market', 'required')
  if (brand && !language) throw wrong('language', 'required')
  const query = {
    period: span.period,
    ...(origin && { origin }),
    ...(brand && market && language && { campaign: { brand, market, language } }),
  }
  return { query, interval: span.interval, period: { period: span.period } }
}

export const originOf = (provider: VisibilityProvider | null): AnswerOrigin =>
  provider === null
    ? 'unknown'
    : isAppProvider(provider)
      ? 'app'
      : provider === 'google_ai_overview' || provider === 'google_ai_mode'
        ? 'search'
        : 'api'
// One answer by its ID. Runs name it even when its wording has to stay in the app.
export async function openAnswer<T>({ db, actor, site }: Call, id: DocumentId, read: Promise<T>) {
  try {
    return await read
  } catch (error) {
    if (error instanceof Fault && error.code === 'not_found')
      if ((await withheldAnswers(db, actor, site.id, undefined, id)).length)
        throw new Fault('not_shared')
    throw error
  }
}
// Why figures are missing. Some answers were bought without the consent to hand them on. When
// nothing else is left the call is refused, so nobody reads the gap as a bad result.
export async function answerGaps(
  { db, actor, site }: Call,
  {
    any,
    fields,
    period,
    origin,
  }: { any: boolean; fields: string[]; period?: AnswerPeriod; origin?: AnswerOrigin | null | undefined },
): Promise<Missing[]> {
  const hidden = (await withheldAnswers(db, actor, site.id, period)).filter(
    ({ provider }) => !origin || originOf(provider) === origin,
  )
  if (hidden.length && !any) throw new Fault('not_shared')
  const missing: Missing[] = any ? [] : [{ fields, reason: 'not_measured' }]
  if (hidden.length)
    missing.push({
      fields: hidden.map(({ provider }) => `assistants.${provider ?? 'unknown'}`),
      reason: 'not_shared',
    })
  return missing
}
