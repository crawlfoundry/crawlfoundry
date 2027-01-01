import { z } from 'zod'
import {
  MeasuredSourcesExport,
  MeasuredSourcesExportQuery,
} from '@crawlfoundry/contracts/visibility-measured'
import { sample } from '@crawlfoundry/contracts/agent/ai-visibility'
import * as shapes from '@crawlfoundry/contracts/agent/ai-measured'
import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import type {
  MeasuredAnswer,
  MeasuredAssistant,
  MeasuredQuestions,
} from '@crawlfoundry/contracts/visibility-measured'
import { MeasurementQuery, Measurements } from '@crawlfoundry/contracts/visibility-summary'
import {
  Fault,
  readMeasuredQuestions,
  readMeasuredSource,
  exportMeasuredSources,
  readMeasuredSources,
  readMeasuredTopics,
  readMeasurements,
} from '../index.ts'
import { answerGaps, citationLink, link } from './ai-query.ts'
import { fitting, omit } from './measuring.ts'
import { slice } from './paging.ts'
import { inPages } from './ranking-query.ts'
import { capability, type Call } from './registry.ts'

export const exportSources = capability({
  id: 'ai_visibility.source_export',
  right: 'read',
  title: { de: 'Quellen zum Herunterladen', en: 'Export AI sources' },
  text: {
    de: 'Lies die zum Herunterladen freigegebenen Seiten und Domains der letzten Messung.',
    en: 'Export permitted pages or domains of the latest measurement, optionally selected by item.',
  },
  input: z.strictObject({ selection: MeasuredSourcesExportQuery }),
  output: MeasuredSourcesExport.omit({ workspaceId: true, rows: true }).extend({
    items: MeasuredSourcesExport.shape.rows,
  }),
  paged: true,
  usual: 5,
  rest: { method: 'POST', path: '/ai/measurements/sources/export' },
  untrusted: ['assistants', 'items'],
  example: { selection: { days: 30, view: 'pages' } },
  async run({ db, actor, site, page }, { selection }) {
    const found = await exportMeasuredSources(db, actor, site.id, selection)
    const { current, at, allowed, answers, assistants } = found
    const { items, ...rest } = slice(page, found.rows)
    return { data: { current, at, allowed, answers, assistants, items }, ...rest }
  },
})

const usualDays = 90
type Head = Pick<
  MeasuredQuestions,
  'current' | 'at' | 'provisional' | 'running' | 'counting' | 'comparison'
>
const headOf = ({ current, at, provisional, running, counting, comparison }: Head) => ({
  ...{
    measurement: current,
    measuredAt: at === null ? null : instant(at),
    provisional,
    running,
    counting,
  },
  comparison: {
    state: comparison.state,
    measurement: comparison.state === 'ready' ? comparison.id : null,
    measuredAt: comparison.state === 'ready' ? instant(comparison.at) : null,
    coveragePercent: comparison.state === 'none' ? null : comparison.coverage,
  },
})
const stepOf = ({ id, at, answers }: { id: string; at: number; answers: number }) => ({
  ...{ measurement: id, measuredAt: instant(at), answers },
})
const speakers = (rows: MeasuredAssistant[]) =>
  rows.map(({ id, provider, model, origin, answers }) => ({ id, provider, model, origin, answers }))
const gaps = (call: Call, found: Head, days: number | undefined, fields: string[]) =>
  answerGaps(call, {
    ...{ any: found.current !== null, period: { days: days ?? usualDays }, fields },
  })
// A tool shows the newest steps only. The course in full is answered by the REST API.
const recent = <T>(call: Call, rows: T[]) => (call.channel === 'mcp' ? rows.slice(-6) : rows)

export const measurements = capability({
  id: 'ai_visibility.measurements',
  right: 'read',
  title: { de: 'Alle Assistenten', en: 'All assistants' },
  text: {
    de: 'Nennungen, Links und beste Plätze je Messung, mit Veränderungen und Quellen.',
    en: 'Mentions, links and best ranks per measurement, with changes and sources.',
  },
  input: MeasurementQuery,
  // Competitors to take over are listed by ai_visibility.competitors.
  output: Measurements.omit({ workspaceId: true, offer: true }),
  rest: { method: 'GET', path: '/ai/measurements' },
  untrusted: [
    'names.name',
    'points.brands.domain',
    'points.assistants.model',
    'points.assistants.brands.domain',
    'change.brands.domain',
    'change.assistants.model',
    'won.rows.question',
    'won.rows.model',
    'lost.rows.question',
    'lost.rows.model',
    'pages.rows.key',
    'pages.rows.domain',
    'pages.rows.assistants.model',
    'domains.rows.key',
    'domains.rows.domain',
    'domains.rows.assistants.model',
  ],
  example: { days: 30 },
  async run(call, input) {
    const data = omit(
      await readMeasurements(call.db, call.actor, call.site.id, input),
      'workspaceId',
      'offer',
    )
    return {
      data,
      asOf: data.points.find(({ id }) => id === data.current)?.at,
      source: 'calculated',
      missing: await answerGaps(call, {
        ...{ any: data.current !== null, period: { days: input.days ?? usualDays } },
        fields: ['points', 'change', 'won', 'lost', 'pages', 'domains'],
      }),
      link,
    }
  },
})

const placed = ({ id, at, mentioned, cited, rank, rankReason }: MeasuredAnswer) => ({
  ...{ answerId: id, measuredAt: instant(at), mentioned, cited, rank, rankReason },
})
export const measuredQuestions = capability({
  id: 'ai_visibility.measured_questions',
  right: 'read',
  paged: true,
  title: { de: 'Fragen über alle Assistenten', en: 'Questions over all assistants' },
  text: {
    de: 'Jede beobachtete Frage bei jedem Assistenten: Stand der laufenden Messung, neueste Antwort mit Platz, Veränderung und der Grund, wenn eine Antwort fehlt.',
    en: 'Every watched question at every assistant: progress of the run on its way, newest answer with its rank, change, and the reason when an answer is missing.',
  },
  input: shapes.MeasuredQuestionsInput,
  output: shapes.MeasuredQuestions,
  rest: { method: 'GET', path: '/ai/measurements/questions' },
  untrusted: [
    'assistants.id',
    'assistants.model',
    'items.question',
    'items.topic',
    'items.byAssistant.assistant',
    'course.answers.assistant',
  ],
  example: { days: 30 },
  async run(call, { promptId, topic, search, show, sort = '-added', course = false, days }) {
    const { by, desc } = sorted(sort)
    let found: MeasuredQuestions | undefined
    const { items, total, next } = await inPages(call.page, async (page, size) => {
      found = await readMeasuredQuestions(call.db, call.actor, call.site.id, {
        ...{ days, topic, show, page, size, sort: by, descending: desc },
        ...{ ...(search && { text: search }), ...(promptId && { prompts: [promptId], track: course }) },
      })
      return { items: found.rows, total: found.total }
    })
    if (!found) throw new Fault('internal_error')
    const shown = fitting(call, { items, total, next }, ({ cells }) => 6 + 5 * cells.length)
    return {
      data: {
        ...{ ...headOf(found), assistants: speakers(found.assistants), counts: found.counts },
        items: shown.items.map((row) => ({
          ...{ promptId: row.prompt, question: row.question, topic: row.topic },
          ...{ answers: row.answers, mentioned: row.mentioned, cited: row.cited },
          ...{ mentionedPercent: row.mentionedPercent, changePoints: row.change },
          byAssistant: row.cells.map(({ assistant, state, reason, answer, before }) => ({
            ...{ assistant, state, reason },
            answer: answer && { ...placed(answer), provisional: answer.provisional },
            before: before && placed(before),
          })),
        })),
        course:
          found.track &&
          recent(call, found.track).map(({ id, at, answers }) => ({
            ...{ measurement: id, measuredAt: instant(at) },
            answers: answers.map((row) => ({ assistant: row.assistant, ...placed(row) })),
          })),
      },
      ...{ total, next: shown.next, asOf: found.at, source: 'calculated', link },
      missing: await gaps(call, found, days, ['items']),
    }
  },
})

export const measuredTopics = capability({
  id: 'ai_visibility.measured_topics',
  right: 'read',
  paged: true,
  title: { de: 'Themen über alle Assistenten', en: 'Topics over all assistants' },
  text: {
    de: 'Anteil der Nennungen je Thema in der letzten Messung, mit Veränderung, führender Marke und Suchen. Mit topic der Verlauf aller Marken in diesem Thema.',
    en: 'Share of answers that name the brand for each topic in the last measurement, with change, leading brand and searches. With topic the course of every brand in it.',
  },
  input: shapes.MeasuredTopicsInput,
  output: shapes.MeasuredTopics,
  rest: { method: 'GET', path: '/ai/measurements/topics' },
  untrusted: ['items.topic', 'items.leader.domain', 'brands.domain', 'course.brands.domain'],
  example: { topic: sample.topic },
  async run(call, { days, topic }) {
    const found = await readMeasuredTopics(call.db, call.actor, call.site.id, { days, topic })
    if (topic && !found.chosen) throw new Fault('not_found')
    const chosen = topic ? found.chosen : null
    const { items, total, next } = slice(call.page, found.topics)
    return {
      data: {
        ...{ ...headOf(found), mentionedPercent: found.mentionedPercent, searches: found.demand },
        items: items.map((row) => ({
          ...{ topic: row.topic, important: row.important, questions: row.questions },
          ...{ answers: row.answers, mentioned: row.mentioned, cited: row.cited },
          ...{ mentionedPercent: row.mentionedPercent, citedPercent: row.citedPercent },
          ...{ changePoints: row.change, leader: row.leader },
          ...{ searchesPerMonth: row.demand.searches, worthWorkFor: row.stakes },
        })),
        brands: chosen && chosen.brands.map(({ change, ...row }) => ({ ...row, changePoints: change })),
        course:
          chosen &&
          recent(call, chosen.points).map((point) => ({ ...stepOf(point), brands: point.brands })),
      },
      ...{ total, next, asOf: found.at, source: 'calculated', link },
      missing: await gaps(call, found, days, ['items', 'brands', 'course']),
    }
  },
})

const groupOf = ({
  answers,
  percent,
  change,
}: {
  answers: number
  percent: number | null
  change: number | null
}) => ({
  ...{ answers, percent, changePoints: change },
})
export const measuredSources = capability({
  id: 'ai_visibility.measured_sources',
  right: 'read',
  paged: true,
  brief: ['item', 'owner', 'answers', 'percent', 'questions', 'changePoints'],
  title: { de: 'Quellen über alle Assistenten', en: 'Sources over all assistants' },
  text: {
    de: 'Seiten oder Domains, die Antworten der letzten Messung verlinken oder lesen, mit Anteil, Veränderung und dem Verlauf eigener, fremder und der von Wettbewerbern.',
    en: 'Pages or domains that answers of the last measurement link to or read, with share, change and the course of own ones, those of competitors and others.',
  },
  input: shapes.MeasuredSourcesInput,
  output: shapes.MeasuredSources,
  rest: { method: 'GET', path: '/ai/measurements/sources' },
  untrusted: [
    'assistants.id',
    'assistants.model',
    'items.item',
    'items.domain',
    'items.byAssistant.assistant',
  ],
  example: { days: 30 },
  async run(call, { days, level = 'pages', search, sort = '-answers', ...input }) {
    const { by, desc } = sorted(sort)
    let found: Awaited<ReturnType<typeof readMeasuredSources>> | undefined
    const { items, total, next } = await inPages(call.page, async (page, size) => {
      found = await readMeasuredSources(call.db, call.actor, call.site.id, {
        ...{ ...input, days, view: level, page, size, sort: by, descending: desc },
        ...(search && { text: search }),
      })
      return { items: found.rows, total: found.total }
    })
    if (!found) throw new Fault('internal_error')
    const { groups } = found
    return {
      data: {
        ...{ ...headOf(found), answers: found.answers, assistants: speakers(found.assistants) },
        groups: { own: groupOf(groups.own), rival: groupOf(groups.rival), other: groupOf(groups.other) },
        course: recent(call, found.points).map((point) => ({
          ...{ ...stepOf(point), own: point.own, rival: point.rival, other: point.other },
        })),
        items: items.map(({ change, assistants, ...row }) => ({
          ...{ ...row, changePoints: change },
          byAssistant: Object.entries(assistants).map(([assistant, answers]) => ({
            ...{ assistant, answers },
          })),
        })),
      },
      ...{ total, next, asOf: found.at, source: 'calculated', link: citationLink },
      missing: await gaps(call, found, days, ['items', 'groups', 'course']),
    }
  },
})

export const measuredSource = capability({
  id: 'ai_visibility.measured_source',
  right: 'read',
  title: { de: 'Eine Quelle über alle Assistenten', en: 'One source over all assistants' },
  text: {
    de: 'Eine Seite oder Domain mit den Fragen und Antworten dahinter und ihrem Verlauf.',
    en: 'One page or domain with the questions and answers behind it and its course.',
  },
  input: shapes.MeasuredSourceInput,
  output: shapes.MeasuredSource,
  rest: { method: 'GET', path: '/ai/measurements/source' },
  untrusted: ['item', 'domain', 'url', 'questions.question', 'questions.answers.assistant'],
  example: { item: sample.cited },
  async run(call, { item, ...input }) {
    const found = await readMeasuredSource(call.db, call.actor, call.site.id, {
      // The list writes a page with its path and a domain without one.
      ...{ ...input, item, view: item.includes('/') ? 'pages' : 'domains' },
    })
    const { domain, owner, url, current, at, answers, cited, read, total } = found
    return {
      data: {
        ...{ item: found.item, domain, owner, url, measurement: current, measuredAt: instant(at) },
        ...{ of: found.of, answers, cited, read, total },
        course: recent(call, found.points).map((point) => ({
          ...{ ...stepOf(point), linked: point.linked },
        })),
        questions: found.questions
          .slice(0, call.channel === 'mcp' ? 20 : 100)
          .map(({ prompt, question, of, answers }) => ({
            ...{ promptId: prompt, question, of },
            answers: answers.map(({ id, assistant, cited }) => ({ answerId: id, assistant, cited })),
          })),
      },
      ...{ asOf: at, source: 'calculated', link: citationLink },
    }
  },
})
