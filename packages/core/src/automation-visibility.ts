import type { CreateScheduleInput, ScheduleRhythm } from '@crawlfoundry/contracts/automation'
import {
  visibilityRunCents,
  type VisibilityProvider,
  type VisibilityTerms,
} from '@crawlfoundry/contracts/visibility'
import { visibilityTotal } from '@crawlfoundry/contracts/visibility-schedule'
import { automation, visibilityRuns, type Scope, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'

// Today's prices of the chosen providers, null when one of them has none (visibilityService).
// account: what sends the questions to the apps. It is stored beside the approval and never shown.
export type VisibilityLookup = (
  tx: Tx,
  scope: Scope,
  providers: readonly VisibilityProvider[],
  agreeing?: { prompts: readonly string[] | null },
) => Promise<{
  terms: VisibilityTerms
  account: string | null
  // Whose data the answers are, for schedules of programs.
  needs?: { supplier: string; product: string; account: string }[]
} | null>
type AiScope = Extract<CreateScheduleInput['scope'], { kind: 'visibility' }>

// How many questions a run asks today. Selected questions that are no longer tracked are skipped.
export async function trackedQuestions(tx: Tx, scope: Scope, config: AiScope) {
  const { questions } = await visibilityRuns.overview(tx, scope)
  if (config.prompts === 'tracked') return questions.length
  const chosen = new Set<string>(config.promptIds)
  return questions.filter((q) => chosen.has(q.prompt)).length
}

export async function visibilityEstimate(
  tx: Tx,
  scope: Scope,
  config: AiScope,
  getVisibility: VisibilityLookup | undefined,
  agreeing = false,
) {
  const prompts = config.prompts === 'tracked' ? null : (config.promptIds ?? [])
  const [offer, questions] = [
    await getVisibility?.(tx, scope, config.providers, agreeing ? { prompts } : undefined),
    await trackedQuestions(tx, scope, config),
  ]
  return { terms: offer?.terms ?? null, account: offer?.account ?? null, questions }
}

// One schedule covers the whole website, so the same answers are never bought twice. The member agrees
// to the prices of this moment. The server stores them, never what the browser sent.
export async function agreeVisibility(
  tx: Tx,
  scope: Scope,
  config: AiScope,
  rhythm: ScheduleRhythm,
  // A lower total than the others allow counts.
  caps: { run: number; month: number; total?: number | undefined },
  except: string | null,
  monthStart: number,
  monthEnd: number,
  getVisibility: VisibilityLookup | undefined,
) {
  if (rhythm.frequency === 'once') throw new Fault('invalid_request')
  const others = await automation.listSchedules(tx, scope, monthStart, monthEnd)
  if (others.some((other) => other.id !== except && other.toolKind === 'visibility'))
    throw new Fault('conflict')
  const { terms, account, questions } = await visibilityEstimate(tx, scope, config, getVisibility, true)
  if (!terms) throw new Fault('not_configured')
  if (!questions) throw new Fault('invalid_request')
  const cost = visibilityRunCents(terms.lines, questions)
  // A limit below the expected cost would leave gaps in the first run already.
  if (caps.run < cost.need) throw new Fault('invalid_request')
  // Whoever pays sees one amount for the whole schedule. Without an end date there is none.
  const now = Date.now()
  const most = cost.whole ? visibilityTotal(rhythm, caps.run, caps.month, now)?.cents : null
  if (most === undefined || most === 0) throw new Fault('invalid_request')
  const total = most && Math.min(most, caps.total ?? most)
  return {
    config: { ...config, agreed: { ...terms, agreedAt: now, totalCents: total } },
    estimate: cost.estimated,
    account,
  }
}
