import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { isAppProvider, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  AssistantChoice,
  AssistantDefaults,
  measurementLimit,
  MeasurementQuery,
  Measurements,
  rivalLimit,
} from '@crawlfoundry/contracts/visibility-summary'
import {
  visibilityBrand,
  visibilityMeasurements as stored,
  visibilitySummary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { bare, comparison, points as whole } from './visibility-figures.ts'
import type { VisibilityService } from './visibility-runs.ts'
import { knownSites, rivalsOf } from './visibility-summary.ts'
import { missingAssistant } from './visibility-terms.ts'

export async function assistantDefaults(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  service: Pick<VisibilityService, 'assistants'>,
  selected?: VisibilityProvider[],
) {
  const available = (await service.assistants(actor, site)).map((item) => item.provider)
  if (selected) {
    const providers = AssistantChoice.shape.providers.parse(selected)
    if (new Set(providers).size !== providers.length) throw new Fault('invalid_request')
    if (providers.some((id) => !available.includes(id))) throw missingAssistant(available)
    await moduleCommand('visibility', db, actor, site, async (tx, s) => {
      if (!(await stored.saveDefaults(tx, s, providers))) throw new Fault('forbidden')
    })
  }
  return moduleQuery('visibility', db, actor, site, AssistantDefaults, async (tx, s) => {
    const chosen = await stored.defaults(tx, s)
    // Like a new schedule it starts without the apps, because they cost extra.
    const direct = available.filter((id) => !isAppProvider(id))
    const first = (direct.length ? direct : available).slice(0, 3)
    return {
      providers: chosen?.filter((id) => available.includes(id)) ?? first,
      unavailable: chosen?.filter((id) => !available.includes(id)) ?? [],
      custom: chosen !== null,
    }
  })
}

type Speaker = Pick<stored.Line, 'provider' | 'model' | 'origin'>
const speaker = ({ provider, model, origin }: Speaker) => ({ provider, model, origin })
type Brand = { domain: string; own: boolean }

// Each brand once over the given assistants.
function brandsOf(known: readonly Brand[], lines: readonly stored.Line[]) {
  const answers = lines.reduce((sum, line) => sum + line.answers, 0)
  const share = (part: number) => (answers ? Math.round((100 * part) / answers) : null)
  return known.map(({ domain, own }) => {
    const rows = lines
      .flatMap((line) => line.brands)
      .filter((row) => (own ? row.own : !row.own && row.domain === domain))
    const mentioned = rows.reduce((sum, row) => sum + row.mentioned, 0)
    const cited = rows.reduce((sum, row) => sum + row.cited, 0)
    const ranks = rows.flatMap((row) => row.best ?? [])
    const bestRank = ranks.length ? Math.min(...ranks) : null
    return {
      ...{ domain, own, mentioned, cited, bestRank },
      mentionedPercent: share(mentioned),
      citedPercent: share(cited),
      reason: !answers
        ? ('no_answers' as const)
        : !mentioned
          ? ('not_mentioned' as const)
          : bestRank === null
            ? ('no_rank' as const)
            : null,
    }
  })
}

// What all figures over all assistants start from: the period, the brands and what is still open.
export async function openMeasurements(tx: Tx, s: Scope, days = 90) {
  const reader = await visibilitySummary.reader(tx, s, { days })
  const { competition } = await visibilitySummary.around(tx, s)
  const rivals = competition
    ? (await visibilitySummary.competitors(tx, s))
        .map(({ id, body }) => ({ id, domain: body.domain, brand: body.brand ?? null }))
        .filter(({ domain }) => bare(domain) !== bare(s.domain))
    : []
  const shown = rivals.slice(0, rivalLimit)
  // The name most of the questions stand for.
  const named = Map.groupBy(reader.questions, ({ brand }) => brand)
  const [own] = [...named].sort(([, a], [, b]) => b.length - a.length)
  return {
    ...{ reader, competition, rivals },
    brands: [
      { domain: s.domain, own: true },
      ...shown.map(({ domain }) => ({ domain, own: false })),
    ] satisfies Brand[],
    names: [
      { domain: s.domain, own: true, name: own?.[0] ?? null },
      ...shown.map(({ domain, brand }) => ({ domain, own: false, name: brand })),
    ],
    // Without the name of a competitor nobody could stand before the own brand.
    ordered: rivals.some(({ brand }) => brand),
    counting: (await visibilityBrand.waiting(tx, s)) > 0,
  }
}

// The latest earlier measurement that can be compared. All changes, wins and losses use this one.
export function reference(spans: readonly stored.Span[]) {
  const at = spans.findIndex((span) => span.last)
  const pairs = spans[at]?.pairs ?? 0
  const earlier = spans
    .slice(0, Math.max(at, 0))
    .reverse()
    .filter((line) => line.pairs && !line.changed)
    .map((line) => ({
      line,
      found: comparison({
        all: pairs + line.pairs - line.common,
        common: line.common,
        before: true,
      }),
    }))
  const ready = earlier.find(({ found }) => found.state === 'ready')
  if (ready?.found.state === 'ready') return { ...ready.found, id: ready.line.point, at: ready.line.at }
  const nearest = earlier[0]?.found
  return nearest?.state === 'partial' ? nearest : { state: 'none' as const }
}

// One answer against the one before: a mention counts more than its place, a place more than a link.
// So every change is either won or lost, never both.
export const direction = (move: { mention: number; citation: number; rank: number | null }) =>
  Math.sign(move.mention || move.rank || move.citation)
const weight = (move: { mention: number; citation: number; rank: number | null }) =>
  Math.abs(move.mention) * 10_000 + Math.abs(move.citation) * 5000 + Math.abs(move.rank ?? 0)
function movements(moves: readonly stored.Move[]) {
  const reason = (mentioned: boolean, place: number | null) =>
    !mentioned ? ('not_mentioned' as const) : place === null ? ('no_rank' as const) : null
  const rows = moves.map((row) => ({
    ...{ prompt: row.prompt, question: row.question, ...speaker(row) },
    ...{ answer: row.answer, earlier: row.earlier, before: row.was_place, now: row.place },
    beforeReason: reason(row.was_mentioned, row.was_place),
    nowReason: reason(row.mentioned, row.place),
    mention: Number(row.mentioned) - Number(row.was_mentioned),
    citation: Number(row.cited) - Number(row.was_cited),
    rank: row.place !== null && row.was_place !== null ? row.was_place - row.place : null,
  }))
  return (sign: 1 | -1, limit: number) => {
    const found = rows
      .filter((move) => direction(move) === sign)
      .sort((a, b) => weight(b) - weight(a) || a.question.localeCompare(b.question))
    return { total: found.length, rows: found.slice(0, limit) }
  }
}

function changeOf(
  { pairs, brands }: Awaited<ReturnType<typeof stored.moves>>,
  known: readonly Brand[],
  lines: readonly stored.Line[],
) {
  const all = Object.values(pairs).reduce((sum, count) => sum + count, 0)
  const step = (rows: typeof brands, count: number) => ({
    mentioned: whole((100 * rows.reduce((sum, row) => sum + row.mentioned, 0)) / count),
    cited: whole((100 * rows.reduce((sum, row) => sum + row.cited, 0)) / count),
  })
  return {
    brands: known.map(({ domain, own }) => ({
      ...{ domain, own },
      ...step(
        brands.filter((row) => (own ? row.own : !row.own && row.domain === domain)),
        all,
      ),
    })),
    assistants: lines.flatMap((line) => {
      const count = pairs[line.who]
      const rows = brands.filter((row) => row.own && row.who === line.who)
      return count ? [{ ...speaker(line), ...step(rows, count) }] : []
    }),
  }
}

const used = ({ answers, cited, read }: Record<'answers' | 'cited' | 'read', number>) => ({
  ...{ answers, cited, read },
})
const listed = (rows: Awaited<ReturnType<typeof stored.sources>>['pages']) => ({
  total: rows[0]?.total ?? 0,
  rows: rows.map((row) => ({
    ...{ key: row.key, domain: row.domain, owner: row.owner, questions: row.questions },
    ...used(row),
    assistants: row.assistants.map((line) => ({ ...speaker(line), ...used(line) })),
  })),
})
const none = { total: 0, rows: [] }

export function measuredHead(
  s: Scope,
  { reader, counting, competition }: Awaited<ReturnType<typeof openMeasurements>>,
  spans: readonly stored.Span[],
) {
  const current = spans.find((span) => span.last)?.point ?? null
  return {
    workspaceId: s.site,
    reason: current
      ? null
      : reader.running
        ? ('running' as const)
        : counting
          ? ('counting' as const)
          : ('no_answers' as const),
    running: reader.running,
    ...{ counting, competition, current },
    provisional: current !== null && current === stored.underway(reader),
    comparison: reference(spans),
  }
}

export function readMeasurements(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: MeasurementQuery,
) {
  const { days, rowLimit = 20, split = 'current' } = MeasurementQuery.parse(input)
  return moduleQuery('visibility', db, actor, site, Measurements, async (tx, s) => {
    const opened = await openMeasurements(tx, s, days)
    const { reader, rivals, brands, names, ordered } = opened
    const lines = await stored.course(tx, s, reader, ordered)
    const course = [...Map.groupBy(lines, (line) => line.point).values()]
    const current = course.find(([line]) => line?.last)
    const head = measuredHead(
      s,
      opened,
      course.flatMap(([line]) => line ?? []),
    )
    const { current: now, comparison: compared } = head
    // Nothing before the older of the two measurements is needed for the rest.
    const from = (at: number | undefined) => ({ ...reader, since: at ?? reader.since })
    const moves =
      now && compared.state === 'ready'
        ? await stored.moves(tx, s, from(compared.at), ordered, { now, before: compared.id })
        : null
    const listOf = movements(moves?.moves ?? [])
    const sources = now
      ? await stored.sources(tx, s, from(current?.[0]?.at), now, knownSites(s, rivals), rowLimit)
      : null
    const askedOf = (group: readonly stored.Line[]) =>
      group
        .map(({ who }) => who)
        .sort((a, b) => (a < b ? -1 : 1))
        .join('\n')
    const points = course.map((group, i) => {
      const [line] = group
      const before = course[i - 1]
      if (!line) throw new Error('A measurement has at least one assistant')
      return {
        ...{ id: line.point, at: line.at, questions: line.questions },
        asked: group.reduce((sum, row) => sum + row.asked, 0),
        answers: group.reduce((sum, row) => sum + row.answers, 0),
        questionsChanged: before ? before[0]?.asked_questions !== line.asked_questions : null,
        assistantsChanged: before ? askedOf(before) !== askedOf(group) : null,
        brands: brandsOf(brands, group),
        assistants: group.map((row) => ({
          ...{ ...speaker(row), asked: row.asked, answers: row.answers },
          ...((split === 'all' || row.point === now) && { brands: brandsOf(brands, [row]) }),
        })),
      }
    })
    return {
      ...{ ...head, names },
      offer: rivals.length ? [] : (await rivalsOf(tx, s)).offer,
      points: points.slice(-measurementLimit),
      change: moves && current ? changeOf(moves, brands, current) : null,
      won: listOf(1, rowLimit),
      lost: listOf(-1, rowLimit),
      pages: sources ? listed(sources.pages) : none,
      domains: sources ? listed(sources.domains) : none,
    }
  })
}
