import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  rivalLimit,
  VisibilitySummary,
  VisibilitySummaryQuery,
  type AnswerOrigin,
  type AnswerPeriod,
  type RivalReason,
} from '@crawlfoundry/contracts/visibility-summary'
import { poolHost } from '@crawlfoundry/contracts/competitors'
import {
  competitors,
  visibilityBrand,
  visibilitySummary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { moduleQuery } from './modules.ts'
import {
  assistants,
  bare,
  changes,
  compared,
  shareOfVoice,
  tally,
  thinned,
  type Rival,
} from './visibility-figures.ts'

// The stored competitors with the reason when there are none, and the domains that are confirmed in
// the competitor analysis only. Without its module the offer stays empty and gives nothing away.
export async function rivalsOf(tx: Tx, s: Scope) {
  const may = await visibilitySummary.around(tx, s)
  if (!may.competition) return { rivals: null, reason: 'module' as const, offer: [] }
  const stored = await visibilitySummary.competitors(tx, s)
  const rivals: Rival[] = stored.map(({ id, body }) => ({
    id,
    domain: body.domain,
    brand: body.brand ?? null,
  }))
  const reason: RivalReason | null = rivals.length ? null : 'none'
  const known = new Set([s.domain, ...rivals.map((rival) => rival.domain)].map(poolHost))
  const offer = may.keywords
    ? (await competitors.confirmed(tx, s)).map((row) => row.host).filter((host) => !known.has(host))
    : []
  return { rivals, reason, offer: offer.slice(0, rivalLimit) }
}

// The websites every link is matched with. Without the module a competitor counts as any other.
export const knownSites = (s: Scope, rivals: readonly Rival[] | null) => [
  { domain: bare(s.domain), owner: 'own' as const },
  ...(rivals ?? []).map((rival) => ({ domain: bare(rival.domain), owner: 'rival' as const })),
]

// One origin only, chosen or the one with the most answers. Two are never added up.
export async function openPeriod(
  tx: Tx,
  s: Scope,
  period: AnswerPeriod,
  wanted?: AnswerOrigin,
  campaign?: VisibilitySummaryQuery['campaign'],
) {
  const all = await visibilitySummary.reader(tx, s, period)
  const name = (text: string) => text.trim().toLowerCase()
  // Every figure counts the answers to these questions only.
  const questions = all.questions.filter(
    (question) =>
      !campaign ||
      (question.market === campaign.market &&
        question.language === campaign.language &&
        name(question.brand) === name(campaign.brand)),
  )
  const reader = { ...all, questions }
  const stored = await visibilitySummary.origins(tx, s, reader)
  const found = stored.filter((row) => row.recent)
  const origins = found.flatMap(({ origin, answers }) => (answers ? { origin, answers } : []))
  const origin = wanted ?? origins[0]?.origin ?? found[0]?.origin ?? null
  const runs = new Map(reader.runs.map((run) => [run.id, run]))
  return {
    reader,
    origin,
    head: {
      workspaceId: s.site,
      period: reader.period,
      zone: reader.zone,
      questions: reader.questions.length,
      origins,
      origin,
      running: reader.running,
      waiting: found.find((row) => row.origin === origin)?.waiting ?? 0,
      counting: stored.some((row) => row.waiting + row.before > 0),
    },
    // A run has its own moment. Its answers may arrive after midnight.
    placed: <T extends { run: string | null; day: string; at: number }>(point: T) => {
      const run = point.run ? runs.get(point.run) : undefined
      return run ? { ...point, day: run.day, at: run.at } : point
    },
  }
}

export async function periodSummary(tx: Tx, s: Scope, input: VisibilitySummaryQuery) {
  const { reader, origin, head, placed } = await openPeriod(
    tx,
    s,
    input.period,
    input.origin,
    input.campaign,
  )
  const { rivals, reason, offer } = await rivalsOf(tx, s)
  const pairs = origin ? await visibilitySummary.pairs(tx, s, reader, origin) : []
  const voices = origin && rivals?.length ? await visibilitySummary.voices(tx, s, reader, origin) : []
  const points = origin
    ? (await visibilitySummary.points(tx, s, reader, origin)).map(placed).sort((a, b) => a.at - b.at)
    : []
  const total = tally(pairs)
  const sources =
    origin && total.answers
      ? await visibilitySummary.sources(tx, s, reader, origin, knownSites(s, rivals))
      : []
  return {
    ...head,
    measurements: points.length,
    comparison: compared(pairs),
    change: changes(pairs),
    points: thinned(points),
    total: total.answers
      ? {
          ...total,
          questions: new Set(pairs.flatMap((pair) => (pair.answers ? pair.prompt : []))).size,
          assistants: assistants(pairs),
          sources: sources.map(({ domain, answers, own }) => ({ domain, answers, own })),
          sourcesTotal: sources[0]?.total ?? 0,
        }
      : null,
    share: shareOfVoice({
      pairs,
      voices,
      questions: new Map(reader.questions.map((question) => [question.id, question])),
      spelling: await visibilityBrand.spelling(tx, s),
      rivals,
      reason,
      offer,
      domain: s.domain,
    }),
  }
}

export function readVisibilitySummary(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: VisibilitySummaryQuery,
) {
  const query = VisibilitySummaryQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, VisibilitySummary, (tx, s) =>
    periodSummary(tx, s, query),
  )
}
