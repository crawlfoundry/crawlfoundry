import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import type {
  ContentBasis,
  ContentBriefBody,
  ContentDecision,
  ContentGap,
  ContentPage,
  LinkSuggestion,
  LinkSuggestionId,
} from '@crawlfoundry/contracts/agent/content'
import {
  BriefInput,
  BriefSaveInput,
  BriefOnly,
  BriefPrepared,
  BriefReadInput,
  Briefs,
  BriefSaved,
  BriefsInput,
  Care,
  CareInput,
  CareTasksInput,
  Checked,
  CheckInput,
  ContentExportInput,
  DecideLink,
  DecideLinks,
  DecidePage,
  DecidePages,
  Decision,
  Links,
  LinksInput,
  LinkTasksInput,
  Overlaps,
  OverlapsInput,
  PageDetail,
  PageInput,
  PageOnly,
  Pages,
  PagesInput,
  sample,
  StoredBrief,
  TasksOpened,
  TextLinksFound,
  TextLinksInput,
  WritingPlan,
  type Basis,
  type Brief,
  type CareRow,
  type LinkRow,
  type PageRow,
} from '@crawlfoundry/contracts/agent/content-api'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  addresses,
  agentContext,
  briefMarkdown,
  careList,
  careTasks,
  checkAddress,
  checkText,
  contentOverlaps,
  contentPage,
  contentPages,
  createBrief,
  decideContent,
  linksForText,
  linkSuggestions,
  linkTasks,
  listBriefs,
  pageIds,
  prepareBrief,
  readBrief,
  writingPlan,
  Fault,
} from '../index.ts'
import { samePageTasks } from '../task-work.ts'
import type { z } from 'zod'
import { comparisonCapabilities } from './content-comparison.ts'
import { clicks, fact, opportunities, score, steps, task } from './content-scores.ts'
import { wrong } from './execute.ts'
import { refused } from './overview.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { nextPage, offset } from './paging.ts'
import { area, capability, tool, type Answer, type Call } from './registry.ts'

const link = addresses.sitePaths.content
const searchFields = ['clicks', 'clicksBefore', 'impressions', 'position']
// Names the empty fields of an answer instead of the parts of the services.
type Fields = Partial<Record<ContentGap['part'], string[]>>
const gaps = (missing: ContentGap[], fields: Fields) =>
  missing.flatMap(({ part, reason }): Missing[] => {
    const names = fields[part]
    return names ? [{ fields: names, reason }] : []
  })
const inRows = (names: string[]) => names.map((name) => 'items.' + name)
const rows = (...search: string[]): Fields => ({
  audit: ['items'],
  pages: ['items'],
  links: ['items'],
  search: inRows(search),
})

const basisOf = ({ audit, search }: ContentBasis): Basis => ({
  auditAt: audit && instant(audit.checkedAt),
  auditedPages: audit && audit.pages,
  auditComplete: audit && audit.complete,
  searchAt: search && instant(search.fetchedAt),
  searchStale: search && search.stale,
})
function about({ audit, search, missing }: ContentBasis, fields: Fields): Omit<Answer<object>, 'data'> {
  return {
    asOf: Math.max(audit?.checkedAt ?? 0, search?.fetchedAt ?? 0) || null,
    ...(search && { period: { period: search.period } }),
    source: search ? 'mixed' : 'crawl',
    missing: gaps(missing, fields),
    link,
  }
}
const window = ({ page }: Call) => ({ limit: page.limit, offset: offset(page) })
const paged = ({ page }: Call, total: number) => ({ total, next: nextPage(page, total) })
const round = (value: number | null | undefined) => (value == null ? null : Math.round(value * 10) / 10)

function figures({ search }: Pick<ContentPage, 'search'>) {
  return {
    clicks: search?.clicks ?? null,
    clicksBefore: search?.previous?.clicks ?? null,
    impressions: search?.impressions ?? null,
    position: round(search?.position),
  }
}
// Open tasks on the same page, so nobody plans the same work twice. They belong to another area.
async function besideOf(call: Call, by: Parameters<typeof samePageTasks>[3], field: string) {
  const actor = call.as('actions', 'read')
  const found = actor && (await samePageTasks(call.db, actor, call.site.id, by).catch(refused))
  const numbers = new Map(found)
  return {
    of: (key: string) => ({ openTasks: found ? (numbers.get(key) ?? []) : null }),
    missing: found ? [] : [{ fields: [field], reason: 'no_right' as const }],
  }
}
type Beside = Awaited<ReturnType<typeof besideOf>>
const besidePages = (call: Call, pages: ContentPage[], field = 'items.openTasks') =>
  besideOf(call, { pages: pages.map(({ url }) => url) }, field)
const joined = (answer: ReturnType<typeof about>, { missing }: Beside) => ({
  ...answer,
  missing: [...(answer.missing ?? []), ...missing],
})

const baseRow = (page: ContentPage, beside: Beside) => ({
  id: page.pageId,
  url: page.url,
  title: page.title,
  ...figures(page),
  advice: page.care.action,
  ...beside.of(page.url),
  ...(page.decision && { decision: { ...page.decision, at: instant(page.decision.at) } }),
})
const why = ({ care: { reason, also, urgency } }: ContentPage) => ({ reason, also, urgency })
const careRow = (page: ContentPage, beside: Beside): CareRow => ({
  ...baseRow(page, beside),
  ...why(page),
})
const pageRow = (page: ContentPage, beside: Beside): PageRow => ({
  ...baseRow(page, beside),
  kind: page.kind,
  status: page.status,
  indexable: page.indexable,
  words: page.words,
  linksIn: page.incoming,
  linksOut: page.outgoing,
  findings: page.findings,
})
const foreign = ['items.title', 'items.url', 'items.decision.reason']

const inventory = capability({
  id: 'content.pages',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  brief: ['url', 'title', 'clicks', 'clicksBefore', 'position', 'advice', 'findings', 'openTasks'],
  title: { de: 'Inhalte auflisten', en: 'List pages' },
  text: {
    de: 'Alle Seiten aus dem letzten Audit mit Klicks, Befunden und empfohlener Pflege. Wörter, Links und mehr über fields.',
    en: 'All pages of the newest audit with clicks, findings and suggested care. fields adds words, links and more.',
  },
  input: PagesInput,
  output: Pages,
  rest: { method: 'GET', path: '/content/pages' },
  untrusted: foreign,
  example: { state: 'findings', sort: '-clicks' },
  async run(call, filter) {
    const found = await contentPages(call.db, call.actor, call.site.id, { ...filter, ...window(call) })
    const beside = await besidePages(call, found.items)
    return {
      data: {
        basis: basisOf(found),
        items: found.items.map((page) => pageRow(page, beside)),
      },
      ...joined(about(found, rows(...searchFields)), beside),
      ...paged(call, found.total),
    }
  },
})
const care = capability({
  id: 'content.care',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  brief: [
    'url',
    'clicks',
    'clicksBefore',
    'position',
    'advice',
    'reason',
    'also',
    'urgency',
    'openTasks',
  ],
  title: { de: 'Pflegeliste lesen', en: 'Read the care list' },
  text: {
    de: 'Seiten, deren Inhalt Arbeit braucht, das Dringendste zuerst: überarbeiten, zusammenlegen, weiterleiten oder entfernen, mit Grund. Rechtstexte wie das Impressum und reine Servertechnik stehen nur im Audit.',
    en: 'Pages whose content needs work, the most urgent first: refresh, merge, redirect or remove, with the reason. Legal pages such as the imprint and mere server matters are only in the audit.',
  },
  input: CareInput,
  output: Care,
  rest: { method: 'GET', path: '/content/care' },
  untrusted: foreign,
  example: { minClicks: 0 },
  async run(call, { advice, ...filter }) {
    const found = await careList(call.db, call.actor, call.site.id, {
      ...filter,
      ...(advice && { action: advice }),
      ...window(call),
    })
    const beside = await besidePages(call, found.items)
    return {
      data: {
        basis: basisOf(found),
        items: found.items.map((page) => careRow(page, beside)),
      },
      ...joined(about(found, rows(...searchFields)), beside),
      ...paged(call, found.total),
    }
  },
})
type Included = z.infer<typeof PageOnly>['include']
async function detail(call: Call, ref: Parameters<typeof contentPage>[3], include: Included) {
  const found = await contentPage(call.db, call.actor, call.site.id, ref)
  const { page } = found
  const beside = await besidePages(call, [page], 'page.openTasks')
  const most = include ? 50 : 10
  const wants = (part: NonNullable<Included>[number]) => !include || include.includes(part)
  const named = (list: typeof page.links.from) =>
    list.slice(0, most).map(({ pageId, url, title }) => ({ id: pageId, url, title }))
  return {
    data: {
      basis: basisOf(found),
      page: {
        ...{ ...pageRow(page, beside), ...why(page) },
        ...{ description: page.description, depth: page.depth },
      },
      checks: wants('checks') ? page.checks : null,
      queries: wants('queries')
        ? page.queries
            .slice(0, most)
            .map(({ query, clicks, impressions, position, previous, others }) => ({
              query,
              clicks,
              clicksBefore: previous?.clicks ?? null,
              impressions,
              position: round(position),
              others: others.slice(0, 5),
            }))
        : null,
      linksFrom: wants('links') ? named(page.links.from) : null,
      linksTo: wants('links') ? named(page.links.to) : null,
    },
    ...joined(
      about(found, {
        search: [...searchFields.map((name) => 'page.' + name), 'queries'],
        links: ['linksFrom', 'linksTo'],
      }),
      beside,
    ),
  } satisfies Answer<z.infer<typeof PageDetail>>
}
const pageTexts = {
  title: { de: 'Seite im Detail', en: 'One page in detail' },
  text: {
    de: 'Eine Seite mit Prüfungen, Suchanfragen und internen Links.',
    en: 'One page with its checks, search queries and internal links.',
  },
}
const pageFields = ['page', 'queries', 'linksFrom', 'linksTo']
const byAddress = capability({
  id: 'content.page',
  own: ['strategist', 'content_maker'],
  right: 'read',
  ...pageTexts,
  input: PageInput,
  output: PageDetail,
  rest: { method: 'GET', path: '/content/pages/by-url' },
  untrusted: pageFields,
  example: { url: '/rosen' },
  run: (call, { url, include }) => detail(call, { url }, include),
})
const byId = capability({
  id: 'content.page_by_id',
  own: ['strategist', 'content_maker'],
  right: 'read',
  ...pageTexts,
  input: PageOnly,
  output: PageDetail,
  rest: { method: 'GET', path: '/content/pages/{pageId}' },
  untrusted: pageFields,
  example: { pageId: sample.page, include: ['checks'] },
  run: (call, { pageId, include }) => detail(call, { pageId }, include),
})
const overlaps = capability({
  id: 'content.overlaps',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Überschneidungen finden', en: 'Find overlaps' },
  text: {
    de: 'Suchanfragen, für die mehrere eigene Seiten gefunden werden, mit der führenden Seite.',
    en: 'Search queries for which several own pages are found, with the leading page.',
  },
  input: OverlapsInput,
  output: Overlaps,
  rest: { method: 'GET', path: '/content/overlaps' },
  untrusted: ['items.query', 'items.leader', 'items.pages'],
  example: { minImpressions: 1 },
  async run(call, filter) {
    const found = await contentOverlaps(call.db, call.actor, call.site.id, {
      ...filter,
      ...window(call),
    })
    return {
      data: {
        basis: basisOf(found),
        items: found.items.map(({ pages, ...row }) => ({
          ...row,
          found: pages.length,
          pages: pages.slice(0, 5).map(({ url, clicks, impressions, position }) => ({
            ...{ url, clicks, impressions, position: round(position) },
          })),
        })),
      },
      ...about(found, { search: ['items'] }),
      ...paged(call, found.total),
    }
  },
})

// What the client laid down for every text. Only a reader can tell whether a text follows it.
async function rulesOf({ db, as, site }: Call) {
  const actor = as('knowledge', 'read')
  const limits = { most: { rule: 10, decision: 10, goal: 0, fact: 0 }, length: 300 }
  const notes = actor && (await agentContext.projectNotes(db, actor, site.id, limits).catch(refused))
  return notes?.entries.flatMap(({ id, category, title, text, shortened, confirmed }) =>
    category === 'rule' || category === 'decision'
      ? [{ id, kind: category, title, text, shortened, confirmed }]
      : [],
  )
}
const check = capability({
  id: 'content.check',
  own: ['strategist', 'content_maker'],
  right: 'read',
  outward: true,
  title: { de: 'Text oder Seite prüfen', en: 'Check a text or page' },
  text: {
    de: 'Prüft einen Text oder eine Seite der Website auf Aufbau, Lesbarkeit, Keyword, Zahlen ohne Beleg, unerwünschte Wörter und Widersprüche zu geprüften Fakten des Kunden. Seine Regeln und Entscheidungen stehen ungeprüft in clientRules, vergleiche den Text selbst damit. Speichert nichts.',
    en: 'Checks a text or a page of the website for structure, readability, keyword, figures without proof, words to avoid and conflicts with reviewed facts of the client. The rules and decisions of the client come unchecked in clientRules, compare the text with them yourself. Stores nothing.',
  },
  input: CheckInput,
  output: Checked,
  rest: { method: 'POST', path: '/content/checks' },
  untrusted: ['page', 'unproven.quote', 'conflicts', 'clientRules'],
  example: {
    text: '# Rosen schneiden\n\nRosen schneidest du im Frühjahr, wenn die Forsythien blühen.',
    keyword: 'rosen schneiden',
  },
  async run(call, { text, url, title, keyword, language }) {
    const { rulesForChecks } = call.knowledge
    const { db, site } = call
    if ((text === undefined) === (url === undefined)) throw wrong('text', 'text_or_url')
    let found: Awaited<ReturnType<typeof checkText>>
    if (text !== undefined)
      found = await checkText(
        db,
        call.actor,
        site.id,
        { text, title, keyword, language },
        rulesForChecks,
      )
    else {
      // The worker reads the page now, and an order needs more than the right to read.
      const writer = call.as('content', 'write')
      if (!writer) throw wrong('url', 'needs_content_write_send_text')
      found = await checkAddress(db, writer, site.id, { url: url!, keyword }, rulesForChecks)
    }
    const { address, passed, total, facts, conflicts, unproven } = found
    const rules = await rulesOf(call)
    return {
      data: {
        page: address && { url: address.url, title: address.title, readAt: instant(address.readAt) },
        words: found.words,
        passed,
        checked: total,
        checks: found.checks,
        unmeasured: [
          ...found.unmeasured,
          ...(['rule', 'decision'] as const)
            .filter((name) => rules?.some(({ kind }) => kind === name))
            .map((name) => `client_${name}s` as const),
        ],
        clientRules: rules ?? null,
        findings: found.findings,
        unprovenTotal: unproven.length,
        unproven: unproven.slice(0, 10),
        conflictsTotal: conflicts.length,
        conflicts: conflicts.slice(0, 10).map(({ fact, ...row }) => ({
          ...row,
          fact: { ...fact, updatedAt: instant(fact.updatedAt) },
        })),
        facts,
        rules: found.rules,
      },
      source: 'calculated',
      asOf: address?.readAt ?? Date.now(),
      missing: [
        ...(facts === null ? ['facts', 'conflicts'] : []),
        ...(rules ? [] : ['clientRules']),
      ].map((field) => ({ fields: [field], reason: 'no_right' })),
    }
  },
})

const linkFigures = (query: LinkSuggestion['query']) => ({
  query: query?.query ?? null,
  impressions: query?.impressions ?? null,
  position: round(query?.position),
})
const linkRow = ({ source, target, decision, found, ...row }: LinkSuggestion): LinkRow => ({
  id: row.suggestionId,
  from: source.url,
  to: target.url,
  anchor: row.anchor,
  reason: row.reason,
  ...linkFigures(row.query),
  state: row.state,
  ...(decision && { decision: { ...decision, at: instant(decision.at) } }),
  ...(found !== null && { seen: found }),
})
const suggestions = capability({
  id: 'content.links',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  usual: 15,
  title: { de: 'Linkvorschläge lesen', en: 'Read link suggestions' },
  text: {
    de: 'Fehlende interne Links zwischen eigenen Seiten mit Ankertext und Grund, für eine Seite oder für die ganze Website.',
    en: 'Missing internal links between own pages with anchor text and reason, for one page or the whole website.',
  },
  input: LinksInput,
  output: Links,
  rest: { method: 'GET', path: '/content/link-suggestions' },
  untrusted: ['items.from', 'items.to', 'items.anchor', 'items.query', 'items.decision.reason'],
  example: { state: 'open' },
  async run(call, { url, ...filter }) {
    const found = await linkSuggestions(call.db, call.actor, call.site.id, {
      ...filter,
      ...(url !== undefined && { page: { url } }),
      ...window(call),
    })
    return {
      data: { basis: basisOf(found), items: found.items.map(linkRow) },
      ...about(found, rows('query', 'impressions', 'position')),
      ...paged(call, found.total),
    }
  },
})
const textLinks = capability({
  id: 'content.links_for_text',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Links für einen Text finden', en: 'Find links for a text' },
  text: {
    de: 'Findet zu einem neuen Text passende Linkziele mit Ankertext und Seiten, die auf ihn verlinken sollten. Speichert nichts.',
    en: 'Finds link targets with anchor text for a new text and pages that should link to it. Stores nothing.',
  },
  input: TextLinksInput,
  output: TextLinksFound,
  rest: { method: 'POST', path: '/content/link-suggestions/preview' },
  untrusted: ['outgoing', 'incoming'],
  example: { title: 'Rosen im Topf', text: 'Rosen pflegen gelingt auch im Topf auf dem Balkon.' },
  async run(call, text) {
    const found = await linksForText(call.db, call.actor, call.site.id, text)
    const most = call.channel === 'mcp' ? 10 : 20
    const notes = about(found, {
      audit: ['outgoing', 'incoming'],
      pages: ['outgoing', 'incoming'],
      search: ['outgoing.query', 'incoming.query'],
    })
    // Read but without a match. A list that could not be read says so already.
    const read = !notes.missing?.some(({ fields }) => fields.includes('outgoing'))
    const unmatched: Missing = {
      ...{ fields: ['outgoing'], reason: 'nothing_found' },
      next: 'A target counts when its title or a search query of it stands word for word in the text. content_inventory lists the pages to choose from.',
    }
    return {
      data: {
        basis: basisOf(found),
        outgoing: found.outgoing.slice(0, most).map(({ target, anchor, reason, place, query }) => ({
          ...{ to: target.url, toTitle: target.title, anchor, reason, ...place },
          ...linkFigures(query),
        })),
        incoming: found.incoming.slice(0, most).map(({ source, words, query, reason }) => ({
          ...{ from: source.url, fromTitle: source.title, reason, words },
          ...linkFigures(query),
        })),
      },
      ...notes,
      missing: [...(notes.missing ?? []), ...(read && !found.outgoing.length ? [unmatched] : [])],
    }
  },
})

async function decide({ db, actor, site }: Call, change: ContentDecision) {
  if (change.decision === 'rejected' && !change.reason) throw wrong('reason', 'required')
  const { ids, decision } = await decideContent(db, actor, site.id, change)
  return { data: { ids, decision }, asOf: Date.now(), source: 'entered' as const, link }
}
const pageDecision = {
  de: 'Nimmt Seiten aus der Pflegeliste (leave) oder holt sie zurück (open), mit Grund und Enddatum.',
  en: 'Takes pages off the care list (leave) or brings them back (open), with reason and end date.',
}
const linkDecision = {
  de: 'Markiert Linkvorschläge als erledigt, lehnt sie mit Grund ab oder öffnet sie wieder.',
  en: 'Marks link suggestions as done, turns them down with a reason or opens them again.',
}
const decidePages = capability({
  id: 'content.decide_pages',
  right: 'write',
  idempotent: true,
  title: { de: 'Über Seiten entscheiden', en: 'Decide on pages' },
  text: pageDecision,
  input: DecidePages,
  output: Decision,
  rest: { method: 'POST', path: '/content/care/decisions' },
  example: { pages: ['/rosen'], decision: 'leave', reason: 'Saison endet, Text bleibt.' },
  async run(call, { pages, ...change }) {
    const ids = await pageIds(call.db, call.actor, call.site.id, pages)
    return decide(call, { target: 'page', ids, ...change })
  },
})
const decidePage = capability({
  id: 'content.decide_page',
  right: 'write',
  idempotent: true,
  title: decidePages.title,
  text: pageDecision,
  input: DecidePage,
  output: Decision,
  rest: { method: 'PATCH', path: '/content/pages/{pageId}/care' },
  example: { pageId: sample.page, decision: 'open' },
  run: (call, { pageId, ...change }) => decide(call, { target: 'page', ids: [pageId], ...change }),
})
const linkChange = (ids: LinkSuggestionId[], state: 'done' | 'rejected' | 'open', reason?: string) => ({
  target: 'link' as const,
  ids,
  decision: state,
  ...(reason && { reason }),
})
const decideLinks = capability({
  id: 'content.decide_links',
  right: 'write',
  idempotent: true,
  title: { de: 'Über Linkvorschläge entscheiden', en: 'Decide on link suggestions' },
  text: linkDecision,
  input: DecideLinks,
  output: Decision,
  rest: { method: 'POST', path: '/content/link-suggestions/bulk' },
  example: { ids: [sample.link], state: 'done' },
  run: (call, { ids, state, reason }) => decide(call, linkChange(ids, state, reason)),
})
const decideLink = capability({
  id: 'content.decide_link',
  right: 'write',
  idempotent: true,
  title: decideLinks.title,
  text: linkDecision,
  input: DecideLink,
  output: Decision,
  rest: { method: 'PATCH', path: '/content/link-suggestions/{suggestionId}' },
  example: { suggestionId: sample.link, state: 'open' },
  run: (call, { suggestionId, state, reason }) =>
    decide(call, linkChange([suggestionId], state, reason)),
})
// The tasks belong to the Action Center, so opening them needs the right to write there too.
function hands({ actor, as }: Call) {
  const writer = as('actions', 'write')
  if (!writer) throw new Fault('forbidden')
  return { reader: actor, writer }
}
const opened = (tasks: z.output<typeof TasksOpened>['tasks']) => ({
  data: { tasks },
  asOf: Date.now(),
  source: 'entered' as const,
  link,
})
const pageTasks = capability({
  id: 'content.care_tasks',
  right: 'write',
  idempotent: true,
  additive: true,
  title: { de: 'Pflege als Aufgaben einplanen', en: 'Plan care as tasks' },
  text: {
    de: 'Legt je Seite der Pflegeliste eine Aufgabe im Action Center an, mit Befunden, Klicks vorher und nachher und Stand der Daten. Dieselbe Seite ergibt nie eine zweite. Braucht dort das Schreibrecht.',
    en: 'Opens one task in the Action Center per page of the care list, with findings, clicks before and after and the age of the data. The same page never gets a second one. Needs the right to write there.',
  },
  input: CareTasksInput,
  output: TasksOpened,
  rest: { method: 'POST', path: '/content/care/tasks' },
  example: { pages: ['/balkon'] },
  async run(call, { pages }) {
    const tasks = await careTasks(call.db, hands(call), call.site.id, pages)
    const by = { tasks: tasks.map(({ taskId }) => taskId) }
    const beside = await besideOf(call, by, 'tasks.openTasks')
    return {
      ...opened(tasks.map((task) => ({ ...task, ...beside.of(task.taskId) }))),
      missing: beside.missing,
    }
  },
})
const suggestionTasks = capability({
  id: 'content.link_tasks',
  right: 'write',
  idempotent: true,
  additive: true,
  title: { de: 'Linkvorschläge als Aufgaben einplanen', en: 'Plan link suggestions as tasks' },
  text: {
    de: 'Legt je offenem Linkvorschlag eine Aufgabe im Action Center an, mit Linktext und Grund. Braucht dort das Schreibrecht.',
    en: 'Opens one task in the Action Center per open link suggestion, with anchor text and reason. Needs the right to write there.',
  },
  input: LinkTasksInput,
  output: TasksOpened,
  rest: { method: 'POST', path: '/content/link-suggestions/tasks' },
  example: { ids: [sample.back] },
  run: async (call, { ids }) => opened(await linkTasks(call.db, hands(call), call.site.id, ids)),
})

const briefFields: Fields = {
  intent: ['brief.intent'],
  volume: ['brief.volume'],
  questions: ['brief.questions'],
  results: ['brief.results', 'brief.related'],
  facts: ['brief.facts'],
  search: ['brief.overlaps'],
  audit: ['brief.linkTargets', 'brief.overlaps'],
  pages: ['brief.linkTargets'],
}
type Part = NonNullable<z.infer<typeof BriefReadInput>['include']>[number]
// Facts are the long part. All of them together stay below what one answer may hold.
const factChars = { short: 400, full: 3000, all: 30_000 }
function shorten(body: ContentBriefBody, include: Part[] | undefined): ContentBriefBody {
  const wants = (part: Part) => !include || include.includes(part)
  let left = factChars.all
  const most = include ? factChars.full : factChars.short
  return {
    ...body,
    questions: wants('questions') ? body.questions : null,
    related: wants('results') ? body.related.slice(0, 20) : [],
    results: wants('results') ? body.results : null,
    words: wants('facts') ? body.words : undefined,
    facts: !wants('facts')
      ? []
      : body.facts.map((fact) => {
          const text = fact.text.slice(0, Math.min(most, left))
          left -= text.length
          return { ...fact, text }
        }),
    linkTargets: wants('links') ? body.linkTargets : [],
    overlaps: wants('overlaps') ? body.overlaps : [],
  }
}
function briefOf(body: ContentBriefBody, include?: Part[]): Brief {
  const { keyword, url, market, intent, volume, questions, related, results, facts, ...own } = shorten(
    body,
    include,
  )
  const read = <T extends { at: number; purchased: boolean }>({ at, purchased }: T) => ({
    at: instant(at),
    purchased,
  })
  return {
    keyword,
    url,
    market: {
      ...{ market: market.market, language: market.language },
      ...{ device: market.device, location: market.location },
    },
    intent: intent && { value: intent.value, ...read(intent) },
    volume: volume && { value: volume.value, ...read(volume) },
    notes: own.notes,
    ...(own.words && { words: own.words }),
    outline: own.outline,
    questions: questions && { items: questions.items, ...read(questions) },
    related,
    results: results && { items: results.items, types: results.types, ...read(results) },
    facts: facts.map(({ at, ...fact }, index) => ({
      ...fact,
      updatedAt: instant(at),
      shortened: fact.text.length < (body.facts[index]?.text.length ?? 0),
    })),
    linkTargets: own.linkTargets,
    overlaps: own.overlaps.map((row) => ({ ...row, position: round(row.position) })),
    open: body.open,
  }
}
const newest = ({ sources }: ContentBriefBody) => Math.max(0, ...sources.map(({ at }) => at)) || null
// The market of the website counts when the caller names none.
const request = ({ market, ...rest }: z.infer<typeof BriefSaveInput>) => ({
  ...rest,
  ...(market && {
    market: {
      ...{ market: market.market, language: market.language, engine: 'google' as const },
      ...{ device: market.device ?? ('desktop' as const), location: market.location ?? null },
    },
  }),
})
const briefTexts = [
  'brief.keyword',
  'brief.url',
  'brief.market.location',
  'brief.notes',
  'brief.outline',
  'brief.questions',
  'brief.related',
  'brief.results',
  'brief.facts',
  'brief.words',
  'brief.linkTargets',
  'brief.overlaps',
]
const plan = capability({
  id: 'content.plan',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Text planen', en: 'Plan a text' },
  text: {
    de: 'Zeigt das Ziel, den Aufbau, bestätigte Fakten, offene Fragen und Linkziele für ein Keyword.',
    en: 'Shows the goal, outline, confirmed facts, open questions and link targets for a keyword.',
  },
  input: BriefSaveInput,
  output: WritingPlan,
  rest: { method: 'POST', path: '/content/plan' },
  untrusted: ['goal', 'outline', 'pageOne.topics', 'facts', 'words', 'missingFacts', 'linkTargets'],
  example: { keyword: 'rosen pflegen' },
  async run({ db, actor, site }, input) {
    const data = await writingPlan(db, actor, site.id, request(input))
    return {
      data,
      source: 'mixed',
      link,
      missing: [
        ...(data.missingFacts === null
          ? [{ fields: ['facts', 'missingFacts'], reason: 'no_right' as const }]
          : []),
        ...(data.outlineFrom === null ? [{ fields: ['outline'], reason: 'not_measured' as const }] : []),
        ...(data.pageOne === null ? [{ fields: ['pageOne'], reason: 'not_measured' as const }] : []),
      ],
    }
  },
})
const preview = capability({
  id: 'content.brief_preview',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Briefing ansehen', en: 'Preview a briefing' },
  text: {
    de: 'Stellt zu einem Keyword zusammen, was schon gespeichert ist: Suchvolumen, Suchabsicht, Suchergebnisse, Fragen, geprüfte Fakten, Linkziele, eigene Seiten und offene Punkte. Kauft und speichert nichts.',
    en: 'Collects what is already stored for a keyword: volume, intent, search results, questions, reviewed facts, link targets, own pages and open points. Buys and stores nothing.',
  },
  input: BriefInput,
  output: BriefPrepared,
  rest: { method: 'POST', path: '/content/briefs/preview' },
  untrusted: briefTexts,
  example: { keyword: 'rosen pflegen' },
  async run({ db, actor, site }, input) {
    const { body } = await prepareBrief(db, actor, site.id, request(input))
    return {
      data: { brief: briefOf(body) },
      asOf: newest(body),
      source: 'mixed',
      missing: gaps(body.missing, briefFields),
      link,
    }
  },
})
const save = capability({
  id: 'content.brief_save',
  right: 'write',
  additive: true,
  title: { de: 'Briefing speichern', en: 'Save a briefing' },
  text: {
    de: 'Speichert das Briefing zu einem Keyword mit dem heutigen Stand, auf Wunsch mit eigenen Notizen und einer Gliederung. Es ändert sich danach nicht mehr. Kauft nichts.',
    en: 'Stores the briefing for a keyword as it is today, with your own notes and an outline if given. It never changes afterwards. Buys nothing.',
  },
  input: BriefSaveInput,
  output: BriefSaved,
  rest: { method: 'POST', path: '/content/briefs' },
  untrusted: ['keyword', 'url'],
  example: { keyword: 'rosen pflegen' },
  async run({ db, actor, site }, input) {
    const { briefId, createdAt, body } = await createBrief(db, actor, site.id, request(input))
    const { keyword, url, open } = body
    return {
      data: { id: briefId, keyword, url, createdAt: instant(createdAt), open },
      asOf: createdAt,
      source: 'mixed',
      missing: gaps(body.missing, briefFields),
      link,
    }
  },
})
const list = capability({
  id: 'content.briefs',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Briefings auflisten', en: 'List briefings' },
  text: { de: 'Gespeicherte Briefings, das neueste zuerst.', en: 'Stored briefings, newest first.' },
  input: BriefsInput,
  output: Briefs,
  rest: { method: 'GET', path: '/content/briefs' },
  untrusted: ['items.keyword', 'items.url'],
  example: {},
  async run(call, filter) {
    const found = await listBriefs(call.db, call.actor, call.site.id, { ...filter, ...window(call) })
    return {
      data: {
        items: found.items.map(({ briefId, keyword, url, createdAt, open }) => ({
          ...{ id: briefId, keyword, url, createdAt: instant(createdAt), open },
        })),
      },
      asOf: found.items[0]?.createdAt ?? null,
      ...paged(call, found.total),
      link,
    }
  },
})
const read = capability({
  id: 'content.brief',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Briefing lesen', en: 'Read a briefing' },
  text: {
    de: 'Ein gespeichertes Briefing als Daten oder als Markdown.',
    en: 'One stored briefing as data or as Markdown.',
  },
  input: BriefReadInput,
  output: StoredBrief,
  rest: { method: 'GET', path: '/content/briefs/{briefId}' },
  untrusted: [...briefTexts, 'markdown'],
  example: { briefId: sample.brief, format: 'md' },
  async run({ db, actor, site }, { briefId: id, format = 'json', include }) {
    const { createdAt, body } = await readBrief(db, actor, site.id, id)
    return {
      data: {
        id,
        createdAt: instant(createdAt),
        brief: format === 'json' ? briefOf(body, include) : null,
        // The briefing speaks the language of its market.
        markdown:
          format === 'md'
            ? briefMarkdown(shorten(body, include), body.market.language === 'de' ? 'de' : 'en')
            : null,
      },
      asOf: createdAt,
      source: 'mixed',
      missing: gaps(body.missing, briefFields),
      link,
    }
  },
})
const remove = capability({
  id: 'content.brief_delete',
  right: 'delete',
  title: { de: 'Briefing löschen', en: 'Delete a briefing' },
  text: {
    de: 'Legt ein Briefing für 30 Tage in den Papierkorb.',
    en: 'Moves a briefing to the trash for 30 days.',
  },
  input: BriefOnly,
  output: Deleted,
  untrusted: ['label'],
  rest: { method: 'DELETE', path: '/content/briefs/{briefId}' },
  example: { briefId: sample.brief },
  run: async (call, { briefId }) => ({ data: await toTrash(call, 'content.brief', briefId), link }),
})
const restore = capability({
  id: 'content.brief_restore',
  right: 'write',
  title: { de: 'Briefing zurückholen', en: 'Restore a briefing' },
  text: { de: 'Holt ein Briefing aus dem Papierkorb.', en: 'Brings a briefing back from the trash.' },
  input: BriefOnly,
  output: Restored,
  untrusted: ['label'],
  rest: { method: 'POST', path: '/content/briefs/{briefId}/restore' },
  example: { briefId: sample.deleted },
  run: async (call, { briefId }) => ({ data: await fromTrash(call, 'content.brief', briefId), link }),
})
const file = capability({
  id: 'content.export',
  right: 'read',
  title: { de: 'Inhalte als Datei', en: 'Content as a file' },
  text: {
    de: 'Schreibt Seiten, Pflegeliste, Überschneidungen oder Linkvorschläge in eine Datei und nennt ihren Link.',
    en: 'Writes pages, care list, overlaps or link suggestions into a file and names its link.',
  },
  input: ContentExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/content/export' },
  example: { type: 'care', format: 'csv' },
  run: async (call, { type, format }) => ({ data: await asFile(call, `content.${type}`, format) }),
})

export const content = area(
  'content',
  { de: 'Content', en: 'Content' },
  {
    tools: [
      ...comparisonCapabilities,
      tool(
        {
          name: 'content_inventory',
          title: { de: 'Inhalte lesen', en: 'Read the content' },
          text: {
            de: 'opportunities findet Chancen, score bewertet eine Seite mit Verlauf, clicks zeigt ihre Klicks je Woche. care nennt die Seiten, die Arbeit brauchen, das Dringendste zuerst. pages listet alle Seiten, page zeigt eine genau, overlaps nennt Suchanfragen mit mehreren eigenen Seiten. Kostenlos, aus dem letzten Audit und der Search Console. Danach content_briefs mit preview oder content_check.',
            en: 'opportunities finds gaps, score rates a page and shows history, clicks its clicks per week. care names the pages that need work, the most urgent first. pages lists all pages, page shows one in detail, overlaps names queries several own pages compete for. Free, from the newest audit and Search Console. Next: content_briefs with preview, or content_check.',
          },
        },
        { view: { opportunities, score, clicks, care, pages: inventory, page: byAddress, overlaps } },
      ),
      tool(
        {
          name: 'content_check',
          title: check.title,
          text: {
            de: check.text.de + ' Kostenlos. Nutze es für jeden Entwurf vor der Übergabe.',
            en: check.text.en + ' Free. Use it on every draft before handing it over.',
          },
        },
        check,
      ),
      tool(
        {
          name: 'link_suggestions',
          title: { de: 'Interne Links finden', en: 'Find internal links' },
          text: {
            de: 'Fehlende interne Links mit Ankertext und Grund. pages für vorhandene Seiten, text für einen neuen Text vor dem Veröffentlichen. Kostenlos. Danach content_decide.',
            en: 'Missing internal links with anchor text and reason. pages for existing pages, text for a new text before it goes live. Free. Next: content_decide.',
          },
        },
        { view: { pages: suggestions, text: textLinks } },
      ),
      tool(
        {
          name: 'content_decide',
          title: { de: 'Entscheiden und einplanen', en: 'Decide and plan' },
          text: {
            de: 'fact ergänzt Wissen zur Prüfung, brief_task beauftragt einen Entwurf, step_task nächste Schritte aus score. Hält fest, was entschieden ist, damit es nicht wieder vorgeschlagen wird. pages lässt Seiten in Ruhe, links markiert Vorschläge als erledigt oder abgelehnt, open nimmt beides zurück. page_tasks und link_tasks machen daraus Aufgaben für das Team oder einen Agenten. An der Website ändert sich nichts.',
            en: 'fact proposes knowledge for review, brief_task requests a draft, step_task next steps from score. Records what is decided, so it is not suggested again. pages leaves pages alone, links marks suggestions as done or turned down, open takes either back. page_tasks and link_tasks turn them into tasks for the team or an agent. Changes nothing on the website.',
          },
        },
        {
          action: {
            pages: decidePages,
            links: decideLinks,
            fact,
            brief_task: task,
            step_task: steps,
            page_tasks: pageTasks,
            link_tasks: suggestionTasks,
          },
        },
      ),
      tool({ name: 'content_brief_save', title: save.title, text: save.text }, save),
      tool(
        {
          name: 'content_briefs',
          title: { de: 'Briefings zusammenstellen und lesen', en: 'Compile and read briefings' },
          text: {
            de: 'plan zeigt Ziel, Aufbau und fehlende Fakten. preview stellt vor dem Schreiben zu einem Keyword zusammen, was gespeichert ist: Suchabsicht, Fragen, Ergebnisse, geprüfte Fakten, Linkziele und offene Punkte. Speichert nichts, danach content_brief_save. Fehlen Suchergebnisse, nennt keyword_data_preview den Preis. list findet gespeicherte Briefings, brief liest eines, mit format md als Arbeitsvorlage. Kostenlos.',
            en: 'plan shows the goal, outline and missing facts. preview compiles before writing what is stored about a keyword: intent, questions, results, reviewed facts, link targets and open points. It stores nothing, next: content_brief_save. If search results are missing, keyword_data_preview names their price. list finds stored briefings, brief reads one, as a working document with format md. Free.',
          },
        },
        { view: { list, plan, preview, brief: read } },
      ),
    ],
    rest: [byId, decidePage, decideLink, remove, restore, file],
  },
)
