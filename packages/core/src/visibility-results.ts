import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, visibleAnswer } from '@crawlfoundry/contracts/documents'
import {
  answerPages,
  countableAnswer,
  evidence,
  nameMarks,
  ownNames,
  Topic,
} from '@crawlfoundry/contracts/visibility'
import {
  answerDifferences,
  AnswerChanges,
  AnswerDetail,
  AnswerHistory,
  AnswerHistoryQuery,
  AnswerResults,
  BrandReport,
  BrandReportQuery,
  ChangeQuery,
  evidenceLimit,
  historyDayLimit,
  historyPageSize,
  ResultCell,
  ResultQuery,
  ShareQuery,
  TopicFigures,
  TopicQuery,
  VoiceCourse,
  type DemandState,
} from '@crawlfoundry/contracts/visibility-export'
import { z } from 'zod'
import { VisibilityRunDetail } from '@crawlfoundry/contracts/visibility-schedule'
import { rivalLimit, type VisibilitySummaryQuery } from '@crawlfoundry/contracts/visibility-summary'
import {
  agentContext,
  documents,
  visibilityBrand,
  visibilityResults as results,
  visibilityRuns,
  visibilitySummary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { optional } from './content.ts'
import { keywordView } from './keyword-orders.ts'
import { moduleQuery } from './modules.ts'
import {
  compared,
  provokes,
  shareOfVoice,
  sharesOfVoice,
  stakes,
  tally,
  type Rival,
} from './visibility-figures.ts'
import { openPeriod, rivalsOf } from './visibility-summary.ts'

const nameOf = (text: string) => text.trim().toLowerCase()
const counted = (rows: readonly { mentioned: boolean; cited: boolean }[]) => ({
  answers: rows.length,
  mentioned: rows.filter((row) => row.mentioned).length,
  cited: rows.filter((row) => row.cited).length,
})

// The watched questions of the selection, their measured days and the shown one.
async function open(tx: Tx, s: Scope, query: ResultQuery) {
  const { reader } = await openPeriod(tx, s, query.period, query.origin, query.campaign)
  const topics = query.topic ? await results.topics(tx, s) : null
  const wanted = query.prompts && new Set(query.prompts)
  const questions = reader.questions.filter(
    ({ id }) =>
      (!wanted || wanted.has(id)) && (!topics || nameOf(topics.get(id) ?? '') === nameOf(query.topic!)),
  )
  const selection = {
    prompts: questions.map(({ id }) => id),
    zone: reader.zone,
    since: reader.since,
    until: reader.until,
    origin: query.origin,
  }
  const { days, waiting } = await results.days(tx, s, selection)
  const head = { workspaceId: s.site, period: reader.period, questions: questions.length, days, waiting }
  return { head, questions, selection, days, topics }
}

// The matrix of questions and assistants with the course of both.
export function readAnswerResults(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ResultQuery,
) {
  const query = ResultQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, AnswerResults, async (tx, s) => {
    const { head, selection, days } = await open(tx, s, query)
    const day = days.find((other) => other === query.day) ?? null
    const { total, rows: cells } = await results.cells(tx, s, selection, day ?? undefined)
    const shown = day ?? days[0]
    const previous = days.find((other) => shown && other < shown) ?? null
    const before = previous ? (await results.cells(tx, s, selection, previous)).rows : []
    const pairs = answerDifferences(cells, before)
    const course = shown
      ? {
          trends: await results.trends(tx, s, selection, shown),
          tracks: await results.tracks(tx, s, selection, days.slice(days.indexOf(shown))),
        }
      : { trends: [], tracks: [] }
    const models = Map.groupBy(cells, (cell) => nameOf(cell.model))
    return {
      ...head,
      day,
      total,
      cells,
      previous,
      models: [...models].map(([name, rows]) => {
        const both = pairs.filter(({ row }) => nameOf(row.model) === name)
        return {
          model: rows[0]!.model,
          ...counted(rows),
          change: both.length
            ? {
                pairs: both.length,
                mentioned: both.reduce((sum, { mention }) => sum + mention, 0),
                cited: both.reduce((sum, { citation }) => sum + citation, 0),
              }
            : null,
        }
      }),
      ...course,
    }
  })
}

// Every cell of the matrix with its question, for a file (visibility-exports.ts).
export async function answerTable(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ResultQuery,
) {
  return (await answerMatrix(db, actor, workspace, input)).table
}

export function answerMatrix(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ResultQuery,
) {
  const query = ResultQuery.parse(input)
  const row = z.strictObject({ ...ResultCell.shape, question: z.string(), topic: Topic.nullable() })
  const matrix = AnswerResults.pick({ days: true, day: true }).extend({ table: z.array(row) })
  return moduleQuery('visibility', db, actor, workspace, matrix, async (tx, s) => {
    const { questions, selection, days, topics: selected } = await open(tx, s, query)
    const topics = selected ?? (await results.topics(tx, s))
    const day = days.find((other) => other === query.day)
    const { rows } = await results.cells(tx, s, selection, day, null)
    const texts = new Map(questions.map(({ id, text }) => [id, text]))
    const table = rows.map((cell) => ({
      ...cell,
      question: texts.get(cell.prompt)!,
      topic: topics.get(cell.prompt) ?? null,
    }))
    return { table, days, day: day ?? null }
  })
}

// The competitors these answers name and the domains they link to.
export function answersNamed(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  answers: readonly DocumentId[],
) {
  type Found = Awaited<ReturnType<typeof results.named>>
  return moduleQuery('visibility', db, actor, workspace, z.custom<Found>(), (tx, s) =>
    results.named(tx, s, answers),
  )
}

// The names and links are found in the text itself, so they stand here before the answer is counted.
export function readAnswerDetail(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: DocumentId,
) {
  const id = DocumentId.parse(input)
  return moduleQuery('visibility', db, actor, workspace, AnswerDetail, async (tx, s) => {
    const record = await documents.find(tx, s, 'answer', id)
    const source = await results.source(tx, s, id)
    if (record?.body.kind !== 'answer' || !source || !visibleAnswer(record.body.response))
      return undefined
    const body = answerPages(record.body, source.origin)
    const [question] = await visibilityBrand.questions(tx, s, [body.prompt])
    if (!question) return undefined
    const own = ownNames(question.body.brand, await visibilityBrand.spelling(tx, s))
    const countedBody = countableAnswer(body, source.cut)
    const { mentioned, cited } = evidence(countedBody, own, s.domain)
    const { origin, provider, localRun, counted, brands, rank } = source
    return {
      workspaceId: s.site,
      record: { ...record, kind: 'answer' as const, body },
      origin,
      provider,
      ...(localRun && { localRun }),
      mentioned,
      cited,
      rank: (mentioned && (body.mentionRank ?? rank)) || null,
      marks: nameMarks(countedBody.response, own, counted ? source.rivals : []),
      brands: counted ? brands : null,
    }
  })
}

// The stored answers to some questions, page by page, and what the newest of them say.
export function readAnswerHistory(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: z.input<typeof AnswerHistoryQuery>,
) {
  const { prompts, model, day, page, ...filter } = AnswerHistoryQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, AnswerHistory, async (tx, s) => {
    const { zone } = await visibilitySummary.reader(tx, s, { days: 1 })
    const stored = { prompts, zone }
    const asked = { ...stored, model }
    const { days, waiting } = await results.days(tx, s, asked)
    const [last] = (await results.days(tx, s, stored)).days
    const lines = last ? await results.trends(tx, s, stored, last) : []
    const from = days[0] ? Date.parse(days[0]) - (historyDayLimit - 1) * 86_400_000 : 0
    const points = lines
      .filter((line) => !model || nameOf(line.model) === nameOf(model))
      .flatMap((line) => line.points)
      .filter((point) => Date.parse(point.day) >= from)
    const sum = (rows: typeof points, key: 'answers' | 'mentioned' | 'cited') =>
      rows.reduce((all, row) => all + row[key], 0)
    const newest = (await results.cells(tx, s, asked, day, null)).rows
    const { total, rows } = await results.cells(tx, s, asked, day, historyPageSize, {
      ...filter,
      every: !day && !filter.domain,
      offset: (page - 1) * historyPageSize,
    })
    return {
      workspaceId: s.site,
      waiting,
      models: lines.map((line) => line.model),
      newest: counted(newest),
      days: [...Map.groupBy(points, (point) => point.day)]
        .map(([day, rows]) => ({
          day,
          answers: sum(rows, 'answers'),
          mentioned: sum(rows, 'mentioned'),
          cited: sum(rows, 'cited'),
        }))
        .sort((a, b) => a.day.localeCompare(b.day)),
      domains: await results.domains(
        tx,
        s,
        newest.map((row) => row.id),
      ),
      total,
      rows,
    }
  })
}

// Won and lost answers between two measured days.
export function readAnswerChanges(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ChangeQuery,
) {
  const { base: wanted, ...query } = ChangeQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, AnswerChanges, async (tx, s) => {
    const { head, questions, selection, days } = await open(tx, s, query)
    const day = days.find((other) => other === query.day) ?? days[0]
    const earlier = days.filter((other) => day && other < day)
    const base = earlier.find((other) => other === wanted) ?? earlier[0]
    const read = async (on: typeof day) => (on ? (await results.cells(tx, s, selection, on)).rows : [])
    const current = await read(day)
    const pairs = day && base ? answerDifferences(current, await read(base)) : []
    const moves = (key: 'mention' | 'citation' | 'rank') => ({
      won: pairs.filter((pair) => pair[key] > 0).length,
      lost: pairs.filter((pair) => pair[key] < 0).length,
    })
    const texts = new Map(questions.map(({ id, text }) => [id, text]))
    return {
      ...head,
      day: day ?? null,
      base: base ?? null,
      pairs: pairs.length,
      unpaired: day ? current.length - pairs.length : null,
      mentioned: moves('mention'),
      cited: moves('citation'),
      rank: moves('rank'),
      rows: pairs
        .filter((pair) => pair.mention || pair.citation || pair.rank)
        .map(({ row, old }) => ({ question: texts.get(row.prompt)!, now: row, before: old })),
    }
  })
}

type Voice = Awaited<ReturnType<typeof results.voices>>[number]
// The part of the own brand and of every competitor with a stored name, as in shareOfVoice.
function parts(rows: readonly Voice[], domain: string, rivals: readonly Rival[]) {
  const own = rows.find((row) => row.domain === null)?.heard ?? 0
  const heard = new Map(rows.map((row) => [row.domain, row.heard]))
  const brands = [
    { domain, mentioned: own },
    ...rivals
      .filter((rival) => rival.brand)
      .map((rival) => ({ domain: rival.domain, mentioned: heard.get(rival.domain) ?? 0 })),
  ]
  const sum = brands.reduce((all, brand) => all + brand.mentioned, 0)
  return brands.map((brand) => ({
    ...brand,
    share: sum && brands.length > 1 ? Math.round((100 * brand.mentioned) / sum) : null,
  }))
}

async function voicesOf(tx: Tx, s: Scope, query: VisibilitySummaryQuery, topic?: string | null) {
  const opened = await openPeriod(tx, s, query.period, query.origin, query.campaign)
  const topics = await results.topics(tx, s)
  const questions = opened.reader.questions.filter(
    ({ id }) => topic === undefined || nameOf(topics.get(id) ?? '') === nameOf(topic ?? ''),
  )
  const reader = { ...opened.reader, questions }
  const { origin } = opened
  const { rivals, reason, offer } = await rivalsOf(tx, s)
  const pairs = origin ? await visibilitySummary.pairs(tx, s, reader, origin) : []
  const spelling = await visibilityBrand.spelling(tx, s)
  const byId = new Map(questions.map((question) => [question.id, question]))
  // Each question as it was asked once, whoever answered it.
  const provoked = pairs
    .filter(provokes(byId, spelling))
    .map(({ prompt, question }) => ({ prompt, question }))
  const named = reason ? [] : (rivals ?? []).slice(0, rivalLimit)
  return {
    ...opened,
    reader,
    origin,
    rivals,
    reason,
    offer,
    pairs,
    spelling,
    byId,
    provoked,
    named,
    topics,
  }
}

// The share of voice of a period and its course.
export function readVoiceCourse(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ShareQuery,
) {
  const { interval, topic, ...query } = ShareQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, VoiceCourse, async (tx, s) => {
    const { reader, origin, head, rivals, reason, offer, pairs, spelling, byId, provoked, named } =
      await voicesOf(tx, s, query, topic)
    const voices = origin && rivals?.length ? await visibilitySummary.voices(tx, s, reader, origin) : []
    const course = origin ? await results.voices(tx, s, reader, origin, interval, provoked) : []
    const { workspaceId, period, zone, origins, waiting } = head
    const { share, moves } = sharesOfVoice({
      ...{ pairs, voices, rivals, reason, offer, spelling },
      questions: byId,
      domain: s.domain,
    })
    return {
      workspaceId,
      period,
      zone,
      origin,
      origins,
      waiting,
      comparison: compared(pairs),
      ...{ share, moves, interval },
      points: [...Map.groupBy(course, (row) => row.key)].map(([from, rows]) => ({
        from,
        answers: rows.find((row) => row.domain === null)?.asked ?? 0,
        brands: parts(rows, s.domain, named),
      })),
    }
  })
}

type Asked = Awaited<ReturnType<typeof voicesOf>>['reader']['questions'][number]
// The searches for each topic from the keyword database, where it may be read. Buys nothing.
export async function demandOf(
  tx: Tx,
  s: Scope,
  questions: readonly (Asked & { topic: string | null })[],
) {
  const read = await optional(tx, s, 'keywords', async (part) => ({
    rows: await results.demand(part, s, questions),
    withheld: (await agentContext.withheldKeywordData(part, s)).includes('metrics'),
  }))
  const state: DemandState = !read ? 'closed' : read.value.withheld ? 'withheld' : 'open'
  const rows = new Map(read?.value.rows.map(({ topic, ...row }) => [topic, row]))
  return { state, of: (topic: string | null) => rows.get(topic) }
}

// Every topic with its part of all answers, its searches and the share of voice with change and course.
export function readTopics(db: Database, actor: Principal, workspace: WorkspaceId, input: TopicQuery) {
  const { interval, ...query } = TopicQuery.parse(input)
  const view = keywordView(db)
  return moduleQuery('visibility', view, actor, workspace, TopicFigures, async (tx, s) => {
    const found = await voicesOf(tx, s, query)
    const { reader, origin, head, rivals, reason, offer, pairs, spelling, byId, provoked, named } = found
    const topicOf = (id: DocumentId) => found.topics.get(id) ?? null
    const voices = origin && rivals?.length ? await visibilitySummary.voices(tx, s, reader, origin) : []
    const course = origin ? await results.voices(tx, s, reader, origin, interval, provoked, true) : []
    const demand = await demandOf(
      tx,
      s,
      reader.questions.map((question) => ({ ...question, topic: topicOf(question.id) })),
    )
    const all = { rivals, reason, offer, spelling, questions: byId, domain: s.domain }
    const overall = shareOfVoice({ ...all, pairs, voices }).brands[0]!.share
    const total = tally(pairs).answers
    const pairsOf = Map.groupBy(pairs, (pair) => topicOf(pair.prompt))
    const voicesFor = Map.groupBy(voices, (voice) => topicOf(voice.prompt))
    const courseOf = Map.groupBy(course, (row) => row.topic)
    const names = await visibilityBrand.topicNames(tx, s)
    const marked = new Set(names.flatMap((row) => (row.important ? [row.topic] : [])))
    const rows = [...Map.groupBy(reader.questions, ({ id }) => topicOf(id))].map(([topic, asked]) => {
      const part = pairsOf.get(topic) ?? []
      const share = shareOfVoice({ ...all, pairs: part, voices: voicesFor.get(topic) ?? [] })
      const counts = tally(part)
      return {
        ...{ topic, questions: asked.length, ...counts },
        important: topic !== null && marked.has(topic),
        ...{ share: share.brands[0]!.share, change: share.change },
        weight: total && counts.answers ? Math.round((100 * counts.answers) / total) : null,
        demand: demand.of(topic) ?? { searches: null, keywords: 0, measured: 0 },
        points: [...Map.groupBy(courseOf.get(topic) ?? [], (row) => row.key)].map(([from, list]) => ({
          from,
          answers: list.find((row) => row.domain === null)?.asked ?? 0,
          share: parts(list, s.domain, named)[0]!.share,
        })),
      }
    })
    const stakesOf = stakes(rows, overall)
    return {
      ...{ workspaceId: s.site, period: head.period, zone: head.zone, origin, origins: head.origins },
      ...{ waiting: head.waiting, counting: head.counting, comparison: compared(pairs) },
      ...{ asOf: course.length ? Math.max(...course.map((row) => row.last)) : null },
      ...{ reason, offer, interval },
      ...{ share: overall, demand: demand.state, names },
      topics: rows
        .map((row) => ({ ...row, stakes: stakesOf(row) }))
        .sort(
          (a, b) =>
            Number(a.topic === null) - Number(b.topic === null) ||
            b.answers - a.answers ||
            (a.topic ?? '').localeCompare(b.topic ?? ''),
        ),
    }
  })
}

// One run of any age with its questions that have no answer.
export function readVisibilityRun(db: Database, actor: Principal, workspace: WorkspaceId, run: string) {
  const id = z.uuid().parse(run)
  return moduleQuery('visibility', db, actor, workspace, VisibilityRunDetail, (tx, s) =>
    visibilityRuns.detail(tx, s, id),
  )
}

// What the stored answers say about one brand: the newest answer to every question about it.
export function readBrandReport(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: BrandReportQuery,
) {
  const { brand } = BrandReportQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, BrandReport, async (tx, s) => {
    const questions = await results.brandQuestions(tx, s, brand)
    const { zone } = await visibilitySummary.reader(tx, s, { days: 1 })
    const selection = { prompts: questions.map(({ id }) => id), zone }
    const { waiting } = await results.days(tx, s, selection)
    // Each question once for every assistant, never more than there are answers.
    const { rows } = await results.cells(tx, s, selection, undefined, null)
    const byId = new Map<DocumentId, (typeof questions)[number]>(questions.map((q) => [q.id, q]))
    const models = [...Map.groupBy(rows, (row) => nameOf(row.model)).values()].map((list) => ({
      model: list[0]!.model,
      ...counted(list),
      evidence: list.slice(0, evidenceLimit).map((row) => {
        const { text, market, language } = byId.get(row.prompt)!
        return { ...row, question: { text, market, language } }
      }),
    }))
    return {
      workspaceId: s.site,
      brand,
      questions: questions.length,
      waiting,
      models: models.sort(
        (a, b) => b.mentioned / b.answers - a.mentioned / a.answers || a.model.localeCompare(b.model),
      ),
    }
  })
}
