import { z } from 'zod'
import { instant, Instant, periodInput } from '@crawlfoundry/contracts/agent/common'
import { sample } from '@crawlfoundry/contracts/agent/competitors'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  StudyDetail,
  StudyHead,
  StudyId,
  StudyIdea,
  StudyList,
  StudyNotices,
  StudyPage,
  StudyPlan,
  StudyScope,
  StudySlice,
  StudyStart,
  StudyTarget,
  StudyText,
  StudyWatch,
  type StudySource,
} from '@crawlfoundry/contracts/competitor-study'
import { Market } from '@crawlfoundry/contracts/keywords'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import { RankingFilter } from '@crawlfoundry/contracts/rankings'
import { sitePaths } from '../addresses.ts'
import { withheldKeywordData } from '../agent-context.ts'
import { studyService } from '../competitor-study.ts'
import { Fault } from '../fault.ts'
import { withheldMarket } from '../market-access.ts'
import { own, unlessClosed } from './market.ts'
import { pages, periodOf, reach, slice } from './paging.ts'
import { previewed } from './purchases.ts'
import { capability, tool, type Call } from './registry.ts'
import { checked, programInput } from './transport.ts'

const path = '/competitors/studies'
const link = sitePaths.study()
// Autonomous agents get neither studies nor the search lab. The chat has a list of its own.
const read = { right: 'read' } as const
const saved = { source: 'mixed', link } as const
const query = z.strictObject({
  host: StudyScope.shape.host,
  ...periodInput,
  ...RankingFilter.shape,
  ...Market.pick({ device: true, market: true, language: true }).shape,
  location: Market.shape.location.unwrap().optional(),
})
function scopeOf(
  call: Call,
  { host, period, from, to, market, language, device, location, ...filter }: z.output<typeof query>,
) {
  return programInput(StudyScope, {
    host,
    period: periodOf(call, { period, from, to }, '3m', reach.ranks).period,
    filter,
    market: { market, language, device, engine: 'google', location: location ?? null },
  })
}
const host = sample.studyHost
const scope = {
  host,
  period: { from: '2026-01-01', to: '2026-01-31' },
  filter: {},
  market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
} as const
const example = { host, ...scope.period, market: 'DE', language: 'de', device: 'desktop' } as const
const id = sample.study
const head = StudyHead.extend({ createdAt: Instant, finishedAt: Instant.nullable() })
const runOf = (run: StudyHead) => ({
  ...run,
  createdAt: instant(run.createdAt),
  finishedAt: run.finishedAt === null ? null : instant(run.finishedAt),
})
const meta = (run: StudyHead) => ({
  link: sitePaths.study(run.number),
  asOf: run.finishedAt ?? run.createdAt,
  source: 'mixed' as const,
  period: { period: run.scope.period },
})
function checkSources(call: Call, sources: StudySource[]) {
  // A chat is already bound to its single SQL reader.
  if (call.actor.kind === 'chat' || call.actor.kind === 'session') return
  const areas = {
    pages: 'domains',
    keywords: 'domains',
    rankings: 'rankings',
    links: 'backlinks',
    knowledge: 'knowledge',
    content: 'content',
    public: 'competitors',
  } as const
  for (const kind of new Set(sources.map((source) => source.kind)))
    if (!call.as(areas[kind], 'read')) throw new Fault('not_found')
}
export async function studyDetailOf(call: Call, input: StudyId) {
  const found = checked(StudyDetail, await studyService(call.db).detail(call.actor, call.site.id, input))
  if (found.result) checkSources(call, found.result.sources)
  return found
}
// Bought sources of a study that exist and may not leave on this way. Empty for people.
const partOf = { pages: 'pages', keywords: 'ranked', gap: 'gap', linkPages: 'linkPages' } as const
async function withheldSources(call: Call, host: string) {
  const { db, actor, site } = call
  if (actor.kind === 'session') return { some: false, part: () => false }
  const rival = marketNames(host)
  const mine = marketNames(own(call))
  const names = [...rival, ...mine]
  const kept = [
    ...(await withheldMarket(db, actor, site.id, 'keywords', names)),
    ...((await unlessClosed(withheldMarket(db, actor, site.id, 'backlinks', names))) ?? []),
  ]
  const ranks = (await withheldKeywordData(db, actor, site.id, false)).includes('serp')
  return {
    some: ranks || kept.length > 0,
    part: (name: keyof typeof partOf) =>
      kept.some(
        ({ domain, module }) =>
          module === partOf[name] && (name === 'gap' ? mine : rival).includes(domain),
      ),
  }
}
const plan = capability({
  ...read,
  id: 'competitors.study_plan',
  title: { de: 'Tiefenanalyse planen', en: 'Plan a deep analysis' },
  text: {
    de: 'Prüfe Bestand und Lücken kostenlos.',
    en: 'Check sources, reuse and gaps for a confirmed host. No fetch.',
  },
  input: query,
  output: StudyPlan.extend({ active: head.nullable() }),
  rest: { method: 'GET', path: path + '/plan' },
  example,
  untrusted: ['scope', 'sources', 'active.scope'],
  async run(call, asked) {
    const data = await studyService(call.db).plan(call.actor, call.site.id, scopeOf(call, asked))
    checkSources(call, data.sources)
    const withheld = await withheldSources(call, data.scope.host)
    return {
      ...saved,
      period: { period: data.scope.period },
      asOf: Math.max(0, ...data.sources.map((row) => Date.parse(row.day))),
      data: { ...data, active: data.active && runOf(data.active) },
      missing: [
        ...(withheld.some ? [{ fields: ['sources'], reason: 'not_shared' as const }] : []),
        ...data.missing.map((field) => ({
          fields: [field],
          reason: withheld.part(field) ? ('not_shared' as const) : ('not_measured' as const),
        })),
      ],
    }
  },
})
const list = capability({
  ...read,
  id: 'competitors.study_list',
  paged: true,
  title: { de: 'Tiefenanalysen auflisten', en: 'List deep analyses' },
  text: {
    de: 'Gespeicherte Läufe für einen Wettbewerber.',
    en: 'Saved runs for one confirmed competitor.',
  },
  input: StudyList.pick({ host: true }),
  output: z.strictObject({ items: z.array(head) }),
  rest: { method: 'GET', path },
  example: { host },
  untrusted: ['items.scope'],
  async run(call, { host }) {
    const service = studyService(call.db)
    const { items, ...page } = await pages(
      call.page,
      50,
      (page) => service.list(call.actor, call.site.id, { host, page }),
      50,
    )
    const withheld = await withheldSources(call, host)
    return {
      ...{ ...saved, ...page, asOf: items[0]?.createdAt, data: { items: items.map(runOf) } },
      // A run stays closed as long as one of its sources is.
      missing: withheld.some ? [{ fields: ['items'], reason: 'not_shared' }] : [],
    }
  },
})
const sections = [
  'ideas',
  'patterns',
  'topics',
  'versus',
  'history',
  'sources',
  'newWinners',
  'avoid',
] as const
const section = z.enum(sections)
const detailQuery = StudyId.extend({
  section: section
    .optional()
    .describe('Read one section in full, starting at offset. Omitted for the overview.'),
  offset: z.int().nonnegative().optional(),
  idea: StudyTarget.shape.idea.optional().describe('Read one strategy by ID.'),
})

// The full result may exceed the tool budget. Every omitted row remains addressable.
function detailPart(data: StudyDetail, asked: z.output<typeof detailQuery>, compact: boolean) {
  const { result } = data
  const rest: { section: (typeof sections)[number]; offset: number; total: number }[] = []
  if (asked.offset !== undefined && !asked.section) throw new Fault('invalid_request')
  if (asked.idea && asked.section) throw new Fault('invalid_request')
  if (asked.idea && !result?.ideas.some((idea) => idea.id === asked.idea)) throw new Fault('not_found')
  if (result && (compact || asked.section || asked.idea)) {
    let room = (asked.section ? 50000 : 3700) - JSON.stringify(data.run).length
    for (const name of sections) {
      const rows = result[name]
      if (asked.idea && name === 'ideas') {
        result.ideas = result.ideas.filter((idea) => idea.id === asked.idea)
        continue
      }
      const offset = asked.section === name ? (asked.offset ?? 0) : 0
      const total = rows.length
      if (offset > total) throw new Fault('invalid_request')
      rows.splice(0, offset)
      let count = 0
      if (!asked.idea && (!asked.section || asked.section === name)) {
        for (const row of rows) {
          const length = JSON.stringify(row).length + 1
          if (length > room && !(asked.section && !count)) break
          room -= length
          count++
        }
      }
      rows.splice(count)
      if (count + offset < total && (!asked.section || asked.section === name) && !asked.idea)
        rest.push({ section: name, offset: offset + count, total })
    }
  }
  return rest
}

const detail = capability({
  ...read,
  id: 'competitors.study_detail',
  title: { de: 'Tiefenanalyse öffnen', en: 'Open a deep analysis' },
  text: {
    de: 'Themen, Muster und Ideen mit Belegen.',
    en: 'Read topics, patterns, strategies and evidence. Associations do not prove causation.',
  },
  input: detailQuery,
  output: StudyDetail.extend({
    run: head,
    remaining: z.array(
      z.strictObject({ section, offset: z.int().nonnegative(), total: z.int().nonnegative() }),
    ),
  }),
  rest: { method: 'GET', path: path + '/{id}' },
  example: { id },
  untrusted: ['run.scope', 'result'],
  async run(call, asked) {
    const data = await studyDetailOf(call, { id: asked.id })
    const remaining = detailPart(data, asked, call.channel === 'mcp')
    const result = data.result
    if (result && (call.actor.kind === 'own_agent' || call.actor.kind === 'chat')) {
      for (const idea of result.ideas) for (const proof of idea.evidence) proof.title = ''
    }
    return {
      ...meta(data.run),
      data: { ...data, run: runOf(data.run), remaining },
      missing: result
        ? result.coverage.gaps.map((gap) => ({
            fields: [gap],
            reason: gap === 'no_page_history' ? ('no_comparison' as const) : ('not_measured' as const),
          }))
        : [{ fields: ['result'], reason: 'not_measured' as const }],
    }
  },
})
const rows = capability({
  ...read,
  id: 'competitors.study_pages',
  paged: true,
  usual: 5,
  title: { de: 'Beiträge vergleichen', en: 'Compare articles' },
  text: {
    de: 'Stärke und Verlauf je Seite. Besuche sind Schätzungen.',
    en: 'Compare strength and change per URL. Visits are estimates. Keyword trends are separate.',
  },
  input: StudySlice.omit({ page: true }).partial({ sort: true, descending: true }),
  output: z.strictObject({ items: z.array(StudyPage) }),
  rest: { method: 'GET', path: path + '/{id}/pages' },
  example: { id },
  untrusted: [
    'items.url',
    'items.path',
    'items.title',
    'items.topic',
    'items.ownUrl',
    'items.sourceKeys',
    'items.quote',
  ],
  async run(call, { sort = 'strength', descending = true, ...asked }) {
    const { run } = await studyDetailOf(call, { id: asked.id })
    const service = studyService(call.db)
    const { items, ...page } = await pages(
      call.page,
      50,
      (page) => service.rows(call.actor, call.site.id, { ...asked, sort, descending, page }),
      50,
      24,
    )
    const hidden = call.actor.kind === 'own_agent' || call.actor.kind === 'chat'
    return {
      ...meta(run),
      ...page,
      data: {
        items: hidden ? items.map((item) => ({ ...item, title: '', quote: null })) : items,
      },
    }
  },
})
const notices = capability({
  ...read,
  id: 'competitors.study_notices',
  paged: true,
  title: { de: 'Neue Gewinner zeigen', en: 'Show new winners' },
  text: {
    de: 'Ungelesene Meldungen zu vergleichbaren Läufen.',
    en: 'Read personal notices for newly strong pages in comparable runs.',
  },
  input: z.strictObject({}),
  output: StudyNotices,
  rest: { method: 'GET', path: path + '/notices' },
  example: {},
  async run(call) {
    const found = await studyService(call.db).notices(call.actor, call.site.id, {})
    const { items, ...page } = slice(call.page, found.items)
    return { ...saved, ...page, data: { items }, asOf: items[0] && Date.parse(items[0].day) }
  },
})
const state = capability({
  ...read,
  id: 'competitors.study_watch_state',
  title: { de: 'Benachrichtigung prüfen', en: 'Check notification settings' },
  text: {
    de: 'Zeigt, ob du neue Gewinner beobachtest.',
    en: 'Check whether personal notices are enabled for this selection.',
  },
  input: query,
  output: StudyWatch,
  rest: { method: 'GET', path: path + '/watch' },
  example,
  untrusted: ['scope'],
  async run(call, asked) {
    const data = await studyService(call.db).watchState(call.actor, call.site.id, scopeOf(call, asked))
    return { ...saved, data }
  },
})
export const studyViews = {
  study_plan: plan,
  study_list: list,
  study_notices: notices,
  study_watch_state: state,
  study_detail: detail,
  study_pages: rows,
}

const target = capability({
  right: 'write',
  id: 'competitors.study_target',
  idempotent: true,
  title: { de: 'Zielseite wählen', en: 'Choose a target page' },
  text: {
    de: 'Ordne einer Idee eine bestätigte eigene Seite zu.',
    en: 'Bind an idea to a verified own page. Use its ref for actions_save.',
  },
  input: StudyTarget,
  output: StudyIdea,
  rest: { method: 'POST', path: path + '/{id}/target' },
  example: { id, idea: 'feature:tables', page: '/' },
  untrusted: [
    'subject',
    'title',
    'why',
    'firstStep',
    'check',
    'evidence',
    'target',
    'ownPages',
    'phrases',
    'question',
    'ref',
  ],
  async run(call, asked) {
    const reader = call.as('competitors', 'read')
    if (!reader) throw new Fault('forbidden')
    const { run } = await studyDetailOf({ ...call, actor: reader }, { id: asked.id })
    const data = await studyService(call.db).target(call.actor, call.site.id, asked)
    return { ...meta(run), data }
  },
})
const watch = capability({
  right: 'write',
  id: 'competitors.study_watch',
  idempotent: true,
  title: { de: 'Neue Gewinner melden', en: 'Notify me of new winners' },
  text: {
    de: 'Schalte deine Meldungen ein oder aus. Kostenlos.',
    en: 'Enable or disable your notices. No new fetches or purchases.',
  },
  input: StudyWatch,
  output: StudyWatch,
  rest: { method: 'POST', path: path + '/watch' },
  example: { scope, enabled: true },
  untrusted: ['scope'],
  async run(call, asked) {
    const data = await studyService(call.db).watch(call.actor, call.site.id, asked)
    return { ...saved, data }
  },
})
const seen = capability({
  right: 'write',
  id: 'competitors.study_seen',
  idempotent: true,
  title: { de: 'Als gelesen markieren', en: 'Mark as read' },
  text: { de: 'Markiere deine Meldung als gelesen.', en: 'Mark your notice for a run as read.' },
  input: StudyId,
  output: head,
  rest: { method: 'POST', path: path + '/{id}/seen' },
  example: { id },
  untrusted: ['scope'],
  async run(call, asked) {
    const run = await studyService(call.db).seen(call.actor, call.site.id, asked)
    return { ...meta(run), data: runOf(run) }
  },
})
export const studyActions = { study_target: target, study_watch: watch, study_seen: seen }

const start = capability({
  right: 'run',
  id: 'competitors.study_start',
  idempotent: true,
  outward: true,
  title: { de: 'Tiefenanalyse starten', en: 'Start a deep analysis' },
  text: {
    de: 'Lies kostenlos bis zu 200 öffentliche Seiten.',
    en: 'Read up to 200 public pages for free. Reuse requestId on retries. repeatOf names the previous run.',
  },
  input: StudyStart,
  output: head,
  rest: { method: 'POST', path, status: 202 },
  example: { scope, requestId: '4a95c900-d3be-414d-8624-3c7510c130d1' },
  untrusted: ['scope'],
  async run(call, asked) {
    const service = studyService(call.db)
    const reader = call.as('competitors', 'read')
    if (!reader) throw new Fault('forbidden')
    checkSources(call, (await service.plan(reader, call.site.id, asked.scope)).sources)
    const run = await service.start(call.actor, call.site.id, asked)
    return { ...meta(run), data: runOf(run) }
  },
})
const cancel = capability({
  right: 'run',
  id: 'competitors.study_cancel',
  idempotent: true,
  title: { de: 'Tiefenanalyse abbrechen', en: 'Cancel a deep analysis' },
  text: { de: 'Stoppe weitere Abrufe.', en: 'Stop further requests in a running analysis.' },
  input: StudyId,
  output: head,
  rest: { method: 'POST', path: path + '/{id}/cancel' },
  example: { id: sample.activeStudy },
  untrusted: ['scope'],
  async run(call, asked) {
    const run = await studyService(call.db).cancel(call.actor, call.site.id, asked)
    return { ...meta(run), data: runOf(run) }
  },
})
const wording = capability({
  id: 'competitors.study_wording_preview',
  right: 'buy',
  idempotent: true,
  additive: true,
  title: { de: 'Preis für bessere Formulierungen', en: 'Preview wording cost' },
  text: {
    de: 'Nur mit eigenem KI-Zugang. Prüfe den Preis vor der Bestätigung.',
    en: 'Own AI account only. Preview the price before purchases_confirm. Cloud and Connect are closed.',
  },
  input: StudyText,
  output: PurchasePreview,
  rest: { method: 'POST', path: path + '/{id}/wording-preview' },
  example: { id, language: 'de' },
  async run(call, asked) {
    const reader = call.as('competitors', 'read')
    if (!reader) throw new Fault('forbidden')
    await studyDetailOf({ ...call, actor: reader }, { id: asked.id })
    return previewed(call, 'competitors.wording', asked)
  },
})
export const studyTools = [
  tool(
    {
      name: 'competitors_study',
      title: start.title,
      text: {
        de: 'Starte oder stoppe eine kostenlose Tiefenanalyse.',
        en: 'Start or cancel a free deep analysis for a confirmed competitor.',
      },
    },
    { action: { start, cancel } },
  ),
  tool({ name: 'competitors_wording_preview', title: wording.title, text: wording.text }, wording),
]
