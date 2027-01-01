import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { citationExportLimit } from '@crawlfoundry/contracts/visibility-citations'
import {
  MeasuredQuestions,
  MeasuredQuestionsQuery,
  MeasuredSource,
  MeasuredSourceQuery,
  MeasuredSources,
  MeasuredSourcesExport,
  MeasuredSourcesExportQuery,
  MeasuredSourcesQuery,
  MeasuredTopics,
  MeasuredTopicsQuery,
  type MeasurementStop,
  type QuestionView,
  type MeasuredCell,
  type MeasuredQuestion,
} from '@crawlfoundry/contracts/visibility-measured'
import { measurementLimit, type MeasurementId } from '@crawlfoundry/contracts/visibility-summary'
import {
  domainProfile,
  visibilityBrand,
  visibilityMeasured as stored,
  visibilityMeasurements,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { keywordView } from './keyword-orders.ts'
import { keywordOfQuestion } from './question-links.ts'
import { moduleQuery } from './modules.ts'
import { points as whole, stakes } from './visibility-figures.ts'
import { direction, measuredHead, openMeasurements } from './visibility-measurements.ts'
import { runService } from './runs.ts'
import { demandOf } from './visibility-results.ts'
import { knownSites } from './visibility-summary.ts'

// Sources, topics and questions over all assistants. All of them read the measurement that
// readMeasurements shows and compare it with the same earlier one.
async function open(tx: Tx, s: Scope, days: number | undefined) {
  const opened = await openMeasurements(tx, s, days)
  const spans = await visibilityMeasurements.measured(tx, s, opened.reader)
  const head = measuredHead(s, opened, spans)
  const { current: now, comparison } = head
  return {
    ...opened,
    head: { ...head, at: spans.find((span) => span.last)?.at ?? null },
    pair: { now, before: comparison.state === 'ready' ? comparison.id : null },
    steps: spans
      .slice(-measurementLimit)
      .map(({ point: id, at, pairs: answers }) => ({ id, at, answers })),
  }
}
const share = (part: number, all: number) => (all ? Math.round((100 * part) / all) : null)
const byName = (a: string | null, b: string | null) => (a ?? '').localeCompare(b ?? '')

// ---- Sources

const owners = ['own', 'rival', 'other'] as const
type Found = Awaited<ReturnType<typeof stored.sources>>
const each = <T>(value: (owner: (typeof owners)[number]) => T) => ({
  own: value('own'),
  rival: value('rival'),
  other: value('other'),
})
const listed = (found: Found) =>
  found.rows.map(({ moved, ...row }) => ({
    ...row,
    percent: share(row.answers, found.answers) ?? 0,
    change: found.pairs ? whole(moved) : null,
  }))

export function readMeasuredSources(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: MeasuredSourcesQuery,
) {
  const { days, page, size, ...query } = MeasuredSourcesQuery.parse(input)
  return moduleQuery('visibility', db, actor, site, MeasuredSources, async (tx, s) => {
    const { reader, rivals, head, pair, steps } = await open(tx, s, days)
    const { now, before } = pair
    const found = now
      ? await stored.sources(
          tx,
          s,
          reader,
          { now, before },
          { ...query, known: knownSites(s, rivals) },
          { limit: size, offset: (page - 1) * size },
        )
      : null
    const course = new Map(found?.points.map((point) => [point.point, point]))
    return {
      ...head,
      answers: found?.answers ?? 0,
      assistants: found?.assistants ?? [],
      groups: each((owner) => {
        const { answers = 0, moved = 0 } = found?.groups[owner] ?? {}
        return {
          answers,
          percent: share(answers, found?.answers ?? 0),
          change: found?.pairs ? whole(moved) : null,
        }
      }),
      points: steps.map(({ id, at }) => {
        const point = course.get(id)
        return { id, at, answers: point?.answers ?? 0, ...each((owner) => point?.[owner] ?? 0) }
      }),
      counts: each((owner) => found?.counts[owner] ?? 0),
      ...{ total: found?.total ?? 0, page, size },
      rows: found ? listed(found) : [],
    }
  })
}

const checkSize = 5000
// Like exportCitations: every answer behind the list is checked, and one that may not leave stops it.
export function exportMeasuredSources(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: MeasuredSourcesExportQuery,
) {
  const { days, ...query } = MeasuredSourcesExportQuery.parse(input)
  return moduleQuery('visibility', db, actor, site, MeasuredSourcesExport, async (tx, s) => {
    const { reader, rivals, head, pair } = await open(tx, s, days)
    const { now, before } = pair
    const { workspaceId, current, at } = head
    if (!now) return { workspaceId, current, at, allowed: true, answers: 0, assistants: [], rows: [] }
    const found = await stored.sources(
      tx,
      s,
      reader,
      { now, before },
      { ...query, known: knownSites(s, rivals) },
      { limit: citationExportLimit, offset: 0, answers: true },
    )
    // A shortened file would pass for the whole list.
    if (found.total > citationExportLimit) throw new Fault('limit_reached')
    let allowed = true
    for (let from = 0; allowed && from < found.ids.length; from += checkSize) {
      const ids = found.ids.slice(from, from + checkSize)
      allowed = (await domainProfile.exportDecision(tx, s, { kind: 'visibility', ids })).allowed
    }
    return {
      ...{ workspaceId, current, at, allowed, answers: found.answers },
      assistants: found.assistants,
      rows: allowed ? listed(found) : [],
    }
  })
}

export function readMeasuredSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: MeasuredSourceQuery,
) {
  const { days, item, ...query } = MeasuredSourceQuery.parse(input)
  return moduleQuery('visibility', db, actor, site, MeasuredSource, async (tx, s) => {
    const { reader, rivals, head, steps } = await open(tx, s, days)
    const { workspaceId, current, at } = head
    if (!current || !at) return undefined
    const known = knownSites(s, rivals)
    const source = await stored.source(tx, s, reader, current, { ...query, known }, item)
    const { found, points } = source
    if (!found) return undefined
    const course = new Map(points.map((point) => [point.point, point]))
    return {
      ...{ workspaceId, item, ...found, current, at },
      of: course.get(current)?.answers ?? 0,
      assistants: source.assistants,
      points: steps.map(({ id, at }) => {
        const { answers = 0, linked = 0 } = course.get(id) ?? {}
        return { id, at, answers, linked }
      }),
      ...{ total: source.total, questions: source.questions },
    }
  })
}

// ---- Topics

const same = (a: string | null, b: string | null) => a?.toLowerCase() === b?.toLowerCase()

export function readMeasuredTopics(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: MeasuredTopicsQuery,
) {
  const { days, topic: wanted, assistant } = MeasuredTopicsQuery.parse(input)
  return moduleQuery('visibility', keywordView(db), actor, site, MeasuredTopics, async (tx, s) => {
    const { reader, brands, head, pair, steps } = await open(tx, s, days)
    const { now, before } = pair
    const names = await visibilityBrand.topicNames(tx, s)
    const assigned = new Map(
      (await stored.questions(tx, s, { tracked: true, text: '' })).map(({ id, topic }) => [id, topic]),
    )
    const questions = reader.questions.map((row) => ({ ...row, topic: assigned.get(row.id) ?? null }))
    const demand = await demandOf(tx, s, questions)
    const found = now
      ? await stored.topics(tx, s, reader, { now, before, assistant })
      : { cells: [], brands: [], pairs: [], steps: [] }
    const cells = new Map(found.cells.map((cell) => [`${cell.point}\n${cell.topic ?? ''}`, cell]))
    const cellOf = (point: MeasurementId | null, topic: string | null) =>
      cells.get(`${point ?? ''}\n${topic ?? ''}`) ?? { answers: 0, mentioned: 0, cited: 0 }
    const ofBrand = <T extends { topic: string | null; domain: string; own: boolean }>(
      rows: readonly T[],
      topic: string | null,
      brand: (typeof brands)[number],
    ) =>
      rows.filter(
        (row) => row.topic === topic && (brand.own ? row.own : !row.own && row.domain === brand.domain),
      )
    // The share of each brand in the answers of a topic.
    const namedIn = (point: MeasurementId | null, topic: string | null) => {
      const here = found.brands.filter((row) => row.point === point)
      const { answers, mentioned } = cellOf(point, topic)
      return brands.map((brand) => {
        const count = brand.own
          ? mentioned
          : ofBrand(here, topic, brand).reduce((sum, row) => sum + row.mentioned, 0)
        return { ...brand, mentioned: count, mentionedPercent: share(count, answers) }
      })
    }
    const changeOf = (topic: string | null, brand: (typeof brands)[number]) => {
      const pairs = found.pairs.find((row) => row.topic === topic)?.pairs
      const moved = ofBrand(found.steps, topic, brand).reduce((sum, row) => sum + row.moved, 0)
      return pairs ? whole((100 * moved) / pairs) : null
    }
    const own = brands[0]!
    const marked = new Set(names.flatMap((row) => (row.important ? [row.topic] : [])))
    const rows = [...Map.groupBy(questions, (row) => row.topic)].map(([topic, asked]) => {
      const { answers, mentioned, cited } = cellOf(now, topic)
      const [first] = namedIn(now, topic)
        .filter((brand) => brand.mentioned)
        .sort((a, b) => b.mentioned - a.mentioned || Number(b.own) - Number(a.own))
      return {
        ...{ topic, important: topic !== null && marked.has(topic), questions: asked.length },
        ...{ answers, mentioned, cited },
        mentionedPercent: share(mentioned, answers),
        citedPercent: share(cited, answers),
        change: changeOf(topic, own),
        leader: first
          ? { domain: first.domain, own: first.own, mentionedPercent: first.mentionedPercent }
          : null,
        points: steps.map(({ id, at }) => {
          const cell = cellOf(id, topic)
          const percent = share(cell.mentioned, cell.answers)
          return { id, at, answers: cell.answers, mentionedPercent: percent }
        }),
        demand: demand.of(topic) ?? { searches: null, keywords: 0, measured: 0 },
      }
    })
    const all = found.cells.filter((cell) => cell.point === now)
    const overall = share(
      all.reduce((sum, cell) => sum + cell.mentioned, 0),
      all.reduce((sum, cell) => sum + cell.answers, 0),
    )
    const stakesOf = stakes(
      rows.map((row) => ({ ...row, share: row.mentionedPercent })),
      overall,
    )
    const topics = rows
      .map((row) => ({ ...row, stakes: stakesOf({ ...row, share: row.mentionedPercent }) }))
      .sort(
        (a, b) =>
          Number(a.topic === null) - Number(b.topic === null) ||
          b.answers - a.answers ||
          byName(a.topic, b.topic),
      )
    const chosen = wanted === undefined ? topics[0] : topics.find(({ topic }) => same(topic, wanted))
    return {
      ...head,
      ...{ mentionedPercent: overall, demand: demand.state, names, topics },
      chosen: chosen
        ? {
            topic: chosen.topic,
            brands: namedIn(now, chosen.topic).map((brand) => ({
              ...brand,
              change: changeOf(chosen.topic, brand),
            })),
            points: steps.map(({ id, at }) => ({
              ...{ id, at, answers: cellOf(id, chosen.topic).answers },
              brands: namedIn(id, chosen.topic).map(({ domain, own, mentionedPercent }) => ({
                ...{ domain, own, mentionedPercent },
              })),
            })),
          }
        : null,
    }
  })
}

// ---- A measurement on its way

export async function stopMeasurement(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { run: id, stop }: MeasurementStop,
) {
  const runs = runService(db)
  const found = await runs.get(actor, site, id)
  if (found.kind !== 'visibility') throw new Fault('not_found')
  const { cancellable, stopping } = stop ? await runs.cancel(actor, site, id) : found
  return { workspaceId: site, run: id, cancellable, stopping }
}

// ---- Questions

type Latest = stored.LatestAnswer
const placed = ({
  id,
  at,
  mentioned,
  cited,
  rank,
}: Pick<Latest, 'id' | 'at' | 'mentioned' | 'cited' | 'rank'>) => ({
  ...{ id, at, mentioned, cited, rank },
  rankReason: !mentioned ? ('not_mentioned' as const) : rank === null ? ('no_rank' as const) : null,
})
const pending = { waiting: 'waiting', sending: 'asking', ordered: 'asking' } as const
// What the page shows for one question at one assistant.
function cellOf(
  assistant: string,
  latest: Latest | undefined,
  request: stored.LatestRequest | undefined,
): MeasuredCell[] {
  const answer = latest
    ? { ...placed(latest), provisional: latest.provisional, counted: latest.counted }
    : null
  const cell = { assistant, reason: null, answer, before: latest?.before ? placed(latest.before) : null }
  const { state, reason = null } = request ?? {}
  if (state === 'waiting' || state === 'sending' || state === 'ordered')
    return [{ ...cell, state: pending[state], reason }]
  if (state === 'delivered' && request?.counted === false) return [{ ...cell, state: 'counting' }]
  const lost = state && state !== 'delivered'
  // An answer entered by hand can be newer than the request that failed.
  if (lost && !(latest && latest.at > request!.started))
    return [{ ...cell, state: state === 'unresolved' ? 'unresolved' : 'failed', reason }]
  return latest ? [{ ...cell, state: 'answered' }] : []
}
const movedBy = ({ answer, before }: MeasuredCell) =>
  answer && before
    ? direction({
        mention: Number(answer.mentioned) - Number(before.mentioned),
        citation: Number(answer.cited) - Number(before.cited),
        rank: answer.rank !== null && before.rank !== null ? before.rank - answer.rank : null,
      })
    : 0
const shows: Record<QuestionView, (row: MeasuredQuestion) => boolean> = {
  all: () => true,
  missing: (row) => row.answers > 0 && !row.mentioned,
  won: (row) => row.cells.some((cell) => movedBy(cell) > 0),
  lost: (row) => row.cells.some((cell) => movedBy(cell) < 0),
  open: (row) => row.cells.some((cell) => cell.state !== 'answered'),
}
// Higher is better. Without an answer there is nothing to sort by, so these stay at the end.
function standing(row: MeasuredQuestion, assistant: string) {
  const answer = row.cells.find((cell) => cell.assistant === assistant)?.answer
  if (!answer) return null
  return answer.rank === null ? Number(answer.mentioned) : 1 + 1 / answer.rank
}
function sorted(rows: MeasuredQuestion[], sort: string, descending: boolean) {
  const sign = descending ? -1 : 1
  // They come newest first.
  if (sort === 'added') return descending ? rows : rows.toReversed()
  if (sort === 'text' || sort === 'topic')
    return rows.toSorted((a, b) => {
      if (sort === 'text') return sign * byName(a.question, b.question)
      const empty = Number(a.topic === null) - Number(b.topic === null)
      return empty || sign * byName(a.topic, b.topic)
    })
  const value = (row: MeasuredQuestion) =>
    sort === 'share'
      ? row.answers
        ? row.mentioned / row.answers
        : null
      : sort === 'change'
        ? row.change
        : standing(row, sort.slice(3))
  return rows.toSorted((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (x === null || y === null) return Number(x === null) - Number(y === null)
    return sign * (x - y)
  })
}

export function readMeasuredQuestions(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: MeasuredQuestionsQuery,
) {
  const query = MeasuredQuestionsQuery.parse(input)
  const { days, page, size, show, sort, descending, track, ...filter } = query
  return moduleQuery('visibility', db, actor, site, MeasuredQuestions, async (tx, s) => {
    const { reader, ordered, head, pair, steps } = await open(tx, s, days)
    const questions = await stored.questions(tx, s, filter)
    const link =
      filter.prompts?.length === 1 && questions[0] && actor.kind !== 'own_agent' && actor.kind !== 'chat'
        ? await keywordOfQuestion(tx, s, questions[0].body)
        : {}
    const prompts = questions.map(({ id }) => id)
    const run = visibilityMeasurements.underway(reader)
    const found = await stored.answers(tx, s, reader, pair, { prompts, ordered, run, track })
    const requests = await stored.requests(tx, s, reader, prompts)
    // An assistant that nobody has asked since the current measurement has no column any more.
    const since = head.at ?? 0
    const speakers = new Map<
      string,
      { provider: Latest['provider']; model: string; origin: Latest['origin'] }
    >()
    const add = ({
      who,
      provider,
      model,
      origin,
    }: Pick<Latest, 'who' | 'provider' | 'model' | 'origin'>) =>
      speakers.set(who, { provider, model, origin })
    for (const row of requests) if (row.started >= since) add(row)
    for (const row of found.latest) if (row.counted || row.provisional || row.at >= since) add(row)
    const ids = [...speakers.keys()].sort()
    const keyOf = (prompt: DocumentId, who: string) => `${prompt}\n${who}`
    const latest = new Map(found.latest.map((row) => [keyOf(row.prompt, row.who), row]))
    const asked = new Map(requests.map((row) => [keyOf(row.prompt, row.who), row]))
    const course = Map.groupBy(found.points, (point) => point.prompt)
    const rows = questions.map(({ id, version, body, topic }): MeasuredQuestion => {
      const cells = ids.flatMap((who) =>
        cellOf(who, latest.get(keyOf(id, who)), asked.get(keyOf(id, who))),
      )
      const answers = cells.flatMap(({ answer }) => answer ?? [])
      const mentioned = answers.filter((answer) => answer.mentioned).length
      const moves = cells.flatMap(({ answer, before }) =>
        answer && before ? [Number(answer.mentioned) - Number(before.mentioned)] : [],
      )
      const mine = new Map(course.get(id)?.map((point) => [point.point, point]))
      return {
        ...link,
        ...{ prompt: id, version, question: body.text, brand: body.brand, topic },
        ...{ market: body.market, language: body.language, answers: answers.length, mentioned },
        cited: answers.filter((answer) => answer.cited).length,
        mentionedPercent: share(mentioned, answers.length),
        change: moves.length
          ? whole((100 * moves.reduce((sum, move) => sum + move, 0)) / moves.length)
          : null,
        cells,
        points: steps.flatMap(({ id, at }) => {
          const point = mine.get(id)
          return point ? [{ id, at, answers: point.answers, mentioned: point.mentioned }] : []
        }),
      }
    })
    const matching = rows.filter(shows[show])
    return {
      ...head,
      assistants: ids.map((id) => ({
        ...{ id, ...speakers.get(id)! },
        answers: rows.filter((row) => row.cells.some((cell) => cell.assistant === id && cell.answer))
          .length,
      })),
      counts: {
        all: rows.length,
        missing: rows.filter(shows.missing).length,
        won: rows.filter(shows.won).length,
        lost: rows.filter(shows.lost).length,
        open: rows.filter(shows.open).length,
      },
      ...{ total: matching.length, page, size },
      rows: sorted(matching, sort, descending).slice((page - 1) * size, page * size),
      track: track
        ? steps.flatMap(({ id, at }) => {
            const answers = found.track
              .filter((row) => row.point === id)
              .map((row) => ({ assistant: row.who, ...placed(row) }))
            return answers.length ? [{ id, at, answers }] : []
          })
        : null,
    }
  })
}
