import { choose } from './source-actions.ts'
import { ownRecords, disconnect } from './self.ts'
import { z } from 'zod'
import { DataSources } from '@crawlfoundry/contracts/data-suppliers'
import { dataSourceService } from '../data-suppliers.ts'
import { StorageError } from '@crawlfoundry/database'
import { overviewCall } from './execute.ts'
import { compareInput, instant, periodInput, type Missing } from '@crawlfoundry/contracts/agent/common'
import {
  OwnConnection,
  ProjectContext,
  ProjectContextInput,
  SiteList,
  SiteListInput,
  SiteFigures,
  SiteOverview,
  SiteOverviewInput,
  type AreaOverview,
} from '@crawlfoundry/contracts/agent/sites'
import { ConnectionOverview } from '@crawlfoundry/contracts/connections'
import {
  ProgramSearch,
  SearchKind,
  SearchPage,
  SearchPages,
  SearchResults,
} from '@crawlfoundry/contracts/search'
import { addresses, agentContext, connectionOverview, Fault, library } from '../index.ts'
import { searchPages, searchWebsite } from '../search.ts'
import { overviewParts, refused } from './overview.ts'
import { nextPage, offset, periodOf, reach, slice } from './paging.ts'
import { purchased, purchases, stateOfPurchases } from './purchased.ts'
import { area, capability, tool, type Call } from './registry.ts'
import { card, customers, sitesSave, update } from './site-changes.ts'
import { markRead, updatesList } from './updates.ts'
import { budgetOf } from './websites.ts'

function shownRights(rights: SiteList['rights'], archived: boolean) {
  if (!archived) return rights
  return Object.fromEntries(
    Object.entries(rights).map(([area, allowed]) => [area, allowed.filter((right) => right === 'read')]),
  )
}

const list = capability({
  id: 'sites.list',
  right: 'read',
  reach: 'connection',
  paged: true,
  title: { de: 'Websites auflisten', en: 'List websites' },
  text: {
    de: 'Zeigt dir die Websites mit ihren Kunden und die Rechte der Verbindung je Bereich.',
    en: 'Lists the websites with their clients and the rights of this connection in each area.',
  },
  input: SiteListInput,
  output: SiteList,
  untrusted: ['organization.name', 'customer.name', 'items.name', 'items.customer.name'],
  rest: { method: 'GET', path: '/sites' },
  example: {},
  async run({ db, actor, connection, page }, { search }) {
    const { organization, customer, sites } = await agentContext.connectionDirectory(db, actor)
    const text = search?.toLowerCase()
    const { items, ...rest } = slice(
      page,
      text
        ? sites.filter((s) => s.domain.includes(text) || s.name?.toLowerCase().includes(text))
        : sites,
    )
    return {
      ...rest,
      data: { organization, customer, rights: connection.rights, items },
      source: 'entered',
    }
  },
})

const connections = capability({
  id: 'sites.connections',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Verbindungen prüfen', en: 'Check connections' },
  text: {
    de: 'Zeigt den letzten Erfolg je Dienst und die Zahl verbundener Websites in deiner Auswahl.',
    en: 'Shows the last success per service and the number of connected websites in your selection.',
  },
  input: SiteListInput,
  output: ConnectionOverview,
  untrusted: ['items.name', 'items.customer'],
  rest: { method: 'GET', path: '/connection-overview' },
  example: {},
  async run({ db, actor, connection, page }, { search }) {
    const data = await connectionOverview(
      db,
      actor,
      connection.organizationId,
      { search, size: page.limit },
      offset(page),
    )
    return { data, total: data.total, next: nextPage(page, data.total), source: 'entered' }
  },
})

const me = capability({
  id: 'sites.connection',
  right: 'read',
  reach: 'connection',
  title: { de: 'Eigene Verbindung', en: 'Own connection' },
  text: {
    de: 'Sagt, wofür dieser Schlüssel gilt: Kunde, Websites, Rechte, Restbudget und Ablauf.',
    en: 'Says what this key is for: client, websites, rights, budget left and end.',
  },
  input: SiteListInput.pick({}),
  output: OwnConnection,
  untrusted: ['label', 'organization.name', 'customer.name'],
  rest: { method: 'GET', path: '/me' },
  example: {},
  async run({ db, actor, connection }) {
    if (!connection.id) throw new Fault('forbidden')
    const { id, kind, label, sites, rights, createdAt, expiresAt } = connection
    const [{ organization, customer }, budget] = await Promise.all([
      agentContext.connectionWebsites(db, actor),
      budgetOf({ db, actor, connection }),
    ])
    return {
      data: {
        ...{ id, kind, label, organization, customer, websites: sites, rights, budget },
        createdAt: instant(createdAt),
        expiresAt: expiresAt === null ? null : instant(expiresAt),
      },
      source: 'entered',
    }
  },
})

const overviewInput = SiteOverviewInput.extend({ ...periodInput, ...compareInput })
async function readOverview(call: Call, input: z.output<typeof overviewInput>) {
  const named = !input.from && !input.to
  const url = (path: string) => addresses.appUrl(call.origin, call.site.path + path)
  const areas: AreaOverview[] = []
  let newest = 0
  for (const area of input.areas ?? overviewParts.map((part) => part.area)) {
    const none = { area, figures: [], asOf: null, source: null, link: null }
    const known = overviewParts.find((part) => part.area === area)
    const actor = call.as(area, 'read')
    // Some areas have nothing for programs. sites and team stand for the organization.
    if (!actor || !known) {
      areas.push({ ...none, missing: 'no_right' })
      continue
    }
    const { source, link, read, through, today, limit } = known
    const part = await (async () => {
      const last = named ? await through?.(call, actor) : await today?.(call, actor)
      const span = periodOf({ through: last ?? call.today }, input, '1m', limit ?? reach.open)
      const found = await read(call, actor, span, input)
      return { ...found, period: found.period ?? (through && span.period) }
    })().catch(refused)
    newest = Math.max(newest, part?.asOf ?? 0)
    areas.push(
      part
        ? {
            area,
            figures: part.figures.map(({ previous, ...figure }) => ({
              ...figure,
              ...(previous !== null && { previous }),
            })),
            ...(part.period && { period: part.period }),
            asOf: part.asOf ? instant(part.asOf) : null,
            source,
            ...(part.missing && { missing: part.missing }),
            ...(part.next && {
              next: { step: part.next.step, link: url(part.next.link ?? link) },
            }),
            link: url(link),
          }
        : { ...none, missing: 'no_right' },
    )
  }
  return {
    data: { areas },
    asOf: newest || null,
    source: 'mixed' as const,
    link: addresses.sitePaths.dashboard,
  }
}

const overview = capability({
  id: 'sites.overview',
  right: 'read',
  title: { de: 'Website im Überblick', en: 'Website at a glance' },
  text: {
    de: 'Die wichtigsten Zahlen je Bereich mit Tagen, Stand, Link und dem nächsten sinnvollen Schritt. Jeder Bereich endet am letzten Tag mit Daten. Bereiche ohne Daten oder ohne Recht nennen den Grund.',
    en: 'The main figures of every area with their days, a link and the step that helps most next. Every area ends on its own last day with data. Areas without data or without a right name the reason. Free of charge.',
  },
  input: overviewInput,
  output: SiteOverview,
  rest: { method: 'GET', path: '/overview' },
  example: { period: '1m' },
  run: readOverview,
})

function missingFigures(error: unknown) {
  if (error instanceof Fault || error instanceof StorageError) {
    // A website removed meanwhile no longer identifies the key for it.
    if (['forbidden', 'not_found', 'unauthorized'].includes(error.code)) return 'no_right' as const
  }
  return 'unavailable' as const
}

const figures = capability({
  id: 'sites.figures',
  right: 'read',
  reach: 'organization',
  paged: true,
  usual: 5,
  title: { de: 'Websites vergleichen', en: 'Compare websites' },
  text: {
    de: 'Vergleiche bis zu zehn Websites pro Seite. Fehlt eine Zahl, siehst du den Grund.',
    en: 'Compare up to ten websites per page. Missing figures include a reason.',
  },
  input: overviewInput,
  output: SiteFigures,
  rest: { method: 'GET', path: '/sites/figures' },
  example: { areas: ['audit', 'rankings'] },
  async run(call, input) {
    periodOf(call, input, '1m', reach.open)
    const { items: sites, ...rest } = slice(
      { ...call.page, limit: Math.min(call.page.limit, 10) },
      call.connection.sites,
    )
    const items: z.output<typeof SiteFigures>['items'] = []
    let newest = 0
    const requested = input.areas ?? overviewParts.map((part) => part.area)
    for (const { id } of sites) {
      const current = await overviewCall(call, id).catch(missingFigures)
      if (typeof current === 'string') {
        items.push({
          workspaceId: id,
          domain: null,
          missing: current,
          areas: requested.map((area) => ({ area, figures: [], asOf: null, missing: current })),
        })
        continue
      }
      const areas: (typeof items)[number]['areas'] = []
      for (const area of requested) {
        const result = await readOverview(current, { ...input, areas: [area] }).catch(missingFigures)
        if (typeof result === 'string') {
          areas.push({ area, figures: [], asOf: null, missing: result })
          continue
        }
        newest = Math.max(newest, result.asOf ?? 0)
        for (const { figures, asOf, missing, period } of result.data.areas) {
          areas.push({
            area,
            figures,
            asOf,
            ...(period && { period }),
            missing: missing ?? (figures.some((f) => f.value !== null) ? undefined : 'not_measured'),
          })
        }
      }
      items.push({ workspaceId: id, domain: current.site.domain, areas })
    }
    return { ...rest, data: { items }, asOf: newest || null, source: 'mixed' }
  },
})

const brief = { most: { goal: 3, rule: 10, decision: 10, fact: 10 }, length: 400 }
const extensive = { most: { goal: 10, rule: 50, decision: 50, fact: 50 }, length: 4000 }
async function notes(call: Call, full: boolean) {
  const actor = call.as('knowledge', 'read')
  if (!actor) return undefined
  return agentContext.projectNotes(call.db, actor, call.site.id, full ? extensive : brief).catch(refused)
}
async function stock(call: Call) {
  const actor = call.as('keywords', 'read')
  if (!actor) return undefined
  try {
    const first = { order: 'volume', desc: true, page: 1, size: 5 } as const
    const { total, withMetrics, withSerp } = await library(call.db, actor, call.site.id, first)
    const { metrics, serp } = await agentContext.newestReadings(call.db, actor, call.site.id)
    const withheld = await agentContext.withheldKeywordData(call.db, actor, call.site.id)
    const row = (kind: 'keyword_metrics' | 'keyword_positions', known: number, at: number | null) => ({
      kind,
      known,
      total,
      newest: at === null ? null : instant(at),
    })
    return {
      withheld: withheld.length > 0,
      newest: [metrics ?? 0, serp ?? 0],
      rows: [row('keyword_metrics', withMetrics, metrics), row('keyword_positions', withSerp, serp)],
    }
  } catch (error) {
    return refused(error)
  }
}
const search = capability({
  id: 'sites.search',
  right: 'read',
  title: { de: 'Website durchsuchen', en: 'Search a website' },
  text: {
    de: 'Findet Keywords, Seiten, Aufgaben und Berichte, die du lesen darfst.',
    en: 'Find keywords, pages, tasks and reports you may read.',
  },
  input: ProgramSearch,
  output: SearchResults,
  untrusted: ['keyword.name', 'page.name', 'page.title', 'task.name', 'report.name'],
  rest: { method: 'GET', path: '/search' },
  example: { text: 'Rosen', perKind: 2 },
  async run(call, { text, perKind = 4 }) {
    const data = await searchWebsite(call.db, call, call.site.id, { text })
    for (const kind of SearchKind.options) data[kind]?.splice(perKind)
    return { data, source: 'mixed' }
  },
})

const searchPagesView = capability({
  id: 'sites.search_pages',
  right: 'read',
  title: { de: 'Alle Treffer', en: 'All matches' },
  text: {
    de: 'Blättere ab Seite 1 durch alle Treffer. Jede Seite zeigt bis zu acht Treffer je Art.',
    en: 'Read all matches, eight per kind and page. Start at page 1. Set kind for one group.',
  },
  input: SearchPage,
  output: SearchPages,
  untrusted: [
    'keyword.items.name',
    'page.items.name',
    'page.items.title',
    'task.items.name',
    'report.items.name',
  ],
  rest: { method: 'GET', path: '/search/pages' },
  example: { text: 'Rosen', kind: 'keyword', page: 1 },
  async run(call, input) {
    return { data: await searchPages(call.db, call, call.site.id, input), source: 'mixed' }
  },
})

const sources = capability({
  id: 'sites.data_sources',
  right: 'read',
  title: { de: 'Datenquellen der Website', en: 'Website data sources' },
  text: {
    de: 'Welche Quelle liefert welche Daten zuerst?',
    en: 'See which supplier is preferred for each kind of data on this website.',
  },
  input: z.strictObject({}),
  output: DataSources,
  rest: { method: 'GET', path: '/data-sources' },
  example: {},
  async run({ db, actor, site }) {
    return { data: await dataSourceService(db).website(actor, site.id) }
  },
})
const context = capability({
  id: 'sites.context',
  right: 'read',
  title: { de: 'Projekt kennenlernen', en: 'Get to know the project' },
  text: {
    de: 'Marke, Ziele, Regeln und Entscheidungen zur Website, vorhandene Marktdaten samt Alter und die Rechte der Verbindung. Du siehst nur bestätigte Einträge.',
    en: 'Brand, goals, rules and decisions about the website, stored market data with its age and the rights of the connection. Only confirmed entries are visible.',
  },
  input: ProjectContextInput,
  output: ProjectContext,
  rest: { method: 'GET', path: '/context' },
  untrusted: [
    'website.name',
    'website.customer',
    'website.organization',
    'brand',
    'goals',
    'rules',
    'decisions',
    'facts',
  ],
  example: {},
  async run(call, { full = false }) {
    const { db, actor, connection, site } = call
    const { organization, customer, sites } = await agentContext.connectionWebsites(db, actor)
    const website = sites.find(({ id }) => id === site.id)
    if (!website) throw new Fault('not_found')
    const known = await notes(call, full)
    const data = await stock(call)
    const bought = await purchased(call)
    const entries = (category: agentContext.Remark['category']) =>
      (known?.entries ?? [])
        .filter((entry) => entry.category === category)
        .map(({ id, title, text, shortened, confirmed, origin, validUntil, updatedAt }) => ({
          id,
          title,
          text,
          shortened,
          confirmed,
          origin,
          validUntil,
          updatedAt: instant(updatedAt),
        }))
    const missing: Missing[] = []
    if (!known)
      missing.push({ fields: ['brand', 'goals', 'rules', 'decisions', 'facts'], reason: 'no_right' })
    if (!data) missing.push({ fields: ['data'], reason: 'no_right' })
    else if (data.withheld) missing.push({ fields: ['data'], reason: 'not_shared' })
    for (const reason of new Set(bought.hidden.map((area) => area.reason)))
      missing.push({ fields: ['purchased'], reason })
    const profile = known?.profile
    return {
      data: {
        website: { ...website, customer: customer.name, organization: organization.name },
        brand: profile
          ? {
              name: profile.brand,
              audience: profile.audience,
              offer: profile.offer,
              tone: profile.tone,
              shortened: profile.shortened,
              updatedAt: instant(profile.updatedAt),
            }
          : null,
        goals: entries('goal'),
        rules: entries('rule'),
        decisions: entries('decision'),
        facts: entries('fact'),
        purchased: stateOfPurchases(bought.items),
        data: data?.rows ?? [],
        rights: shownRights(connection.rights, website.archived),
        ...(website.archived && {
          next: 'This website is archived. A person restores it in the organization settings under Archive and trash.',
        }),
      },
      asOf:
        Math.max(
          0,
          ...[...(known?.entries ?? [])].map(({ updatedAt }) => updatedAt),
          ...(data?.newest ?? []),
        ) || null,
      source: 'mixed',
      missing,
      link: addresses.sitePaths.knowledge,
    }
  },
})

const own = (use: typeof list) => ({ title: use.title, text: use.text, core: true as const })
export const sites = area(
  'sites',
  { de: 'Websites', en: 'Websites' },
  {
    tools: [
      tool({ name: 'sites_card', title: card.title, text: card.text }, card),
      tool({ name: 'sites_list', ...own(list) }, list),
      tool({ name: 'sites_connections', title: connections.title, text: connections.text }, connections),
      tool({ name: 'sites_figures', title: figures.title, text: figures.text }, figures),
      tool({ name: 'sites_overview', ...own(overview) }, overview),
      tool(
        {
          name: 'project_context',
          title: context.title,
          text: {
            de: 'Was vor der Arbeit an einer Website wichtig ist. overview: Marke, Ziele, Regeln, Entscheidungen, vorhandene Daten und die Rechte der Verbindung. Du siehst nur bestätigte Einträge. purchases: was schon gekauft wurde, wie alt es ist und bis wann es niemand noch einmal kaufen muss. Zeilen mit state current nutzt jede Vorschau kostenlos wieder, bei partly berechnet sie nur die veralteten Werte. Kostenlos.',
            en: 'What matters before working on a website. overview: brand, goals, rules, decisions, stored data and the rights of the connection. Only confirmed entries are visible. purchases: what was bought already, how old it is and until when nobody has to buy it again. Previews reuse rows with state current for free and only charge the outdated values of partly. Free.',
          },
          core: true,
        },
        { view: { overview: context, purchases, sources, search, search_pages: searchPagesView } },
      ),
      ownRecords,
      updatesList,
      sitesSave,
    ],
    rest: [me, customers, update, markRead, choose, disconnect],
  },
)
