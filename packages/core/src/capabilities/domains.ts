import { marketImports } from './market-import.ts'
import type { z } from 'zod'
import {
  ChangesInput,
  DomainExportInput,
  DomainKeywordsInput,
  DomainOnly,
  HistoryInput,
  OpportunitiesInput,
  PagesInput,
  sample,
  SavedKeywords,
  SaveKeywordsInput,
  SnapshotInput,
} from '@crawlfoundry/contracts/agent/domains'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { addresses } from '../index.ts'
import { domainInsightService } from '../domain-insights.ts'
import {
  changeQuery,
  changes,
  course,
  filterOf,
  keywordQuery,
  keywords,
  pageKeywords,
  pageQuery,
  pages,
  rivals,
  snapshot,
  snapshots,
  timeline,
  trends,
} from './domain-lists.ts'
import {
  chanceQuery,
  compare,
  domain,
  history,
  historyQuery,
  list,
  market,
  modules,
  recent,
  opportunities,
  overview,
  rankings,
  read,
  scope,
  status,
  summary,
  words,
} from './domain-views.ts'
import * as checks from './domain-checks.ts'
import { wrong } from './execute.ts'
import { fromTrash, toTrash } from './items.ts'
import { exported, fileOf, lastList, nothing, own, type FileWay } from './market.ts'
import { domainPreview } from './market-purchases.ts'
import { area, capability, tool } from './registry.ts'
import { secondDomain } from './second-source.ts'

// ---------------------------------------------------------------- files and the trash
const files = {
  keywords: fileOf(DomainKeywordsInput, keywordQuery),
  opportunities: fileOf(OpportunitiesInput, chanceQuery),
  pages: fileOf(PagesInput, pageQuery),
  rivals: fileOf(DomainOnly, scope),
  history: fileOf(HistoryInput, historyQuery),
  changes: fileOf(ChangesInput, changeQuery),
} satisfies Record<z.output<typeof DomainExportInput>['type'], FileWay>
const file = capability({
  id: 'domains.export',
  right: read.right,
  title: { de: 'Domaindaten als Datei', en: 'Domain data as a file' },
  text: {
    de: 'Eine Liste als CSV, Excel oder JSON mit denselben Filtern wie die Liste.',
    en: 'One list as CSV, Excel or JSON with the filters of the list.',
  },
  input: DomainExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/domains/{domain}/export' },
  example: { domain, type: 'keywords', format: 'csv', positionMax: 20 },
  run: (call, { type, ...given }) =>
    exported(call, 'domains.' + type, files[type], given, words, given.domain ?? own(call)),
})
const kind = 'domains.snapshot'
const remove = capability({
  id: 'domains.delete_snapshot',
  right: 'delete',
  title: { de: 'Gespeicherte Liste löschen', en: 'Delete a saved list' },
  text: {
    de: 'Legt eine gespeicherte Liste für 30 Tage in den Papierkorb. Ein neuer Abruf kostet wieder.',
    en: 'Moves a saved list to the trash for 30 days. Fetching it again costs money.',
  },
  input: SnapshotInput,
  output: Deleted,
  rest: { method: 'DELETE', path: '/domain-snapshots/{id}' },
  example: { id: sample.removable },
  run: async (call, { id }) => ({ data: await toTrash(call, kind, id) }),
})
const restore = capability({
  id: 'domains.restore_snapshot',
  right: 'write',
  title: { de: 'Gespeicherte Liste zurückholen', en: 'Restore a saved list' },
  text: {
    de: 'Holt eine gespeicherte Liste aus dem Papierkorb zurück.',
    en: 'Brings a saved list back from the trash.',
  },
  input: SnapshotInput,
  output: Restored,
  rest: { method: 'POST', path: '/domain-snapshots/{id}/restore' },
  example: { id: sample.trashed },
  run: async (call, { id }) => ({ data: await fromTrash(call, kind, id) }),
})
const save = capability({
  id: 'domains.save_keywords',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Keywords einer Domain übernehmen', en: 'Save keywords of a domain' },
  text: {
    de: 'Übernimmt genannte Keywords oder jeden Treffer eines Filters in die Keywords der Website, auf Wunsch in eine Liste. Rankings danach mit rankings_track beobachten. Kostenlos.',
    en: 'Takes named keywords or every match of a filter into the keywords of the website, if wanted into a list. To watch rankings use rankings_track afterwards. Free.',
  },
  input: SaveKeywordsInput,
  output: SavedKeywords,
  rest: { method: 'POST', path: '/domains/{domain}/keywords/bulk' },
  untrusted: ['refused.phrase'],
  example: { domain, phrases: [sample.phrase], list: 'Chancen' },
  async run(call, { phrases, filter, except, list, tags, ...asked }) {
    if (!phrases === !filter)
      throw wrong(phrases ? 'filter' : 'phrases', phrases ? 'one_of' : 'required')
    if (except && !filter) throw wrong('except', 'only_filter')
    const done = await domainInsightService(call.db).saveKeywords(call.actor, call.site.id, {
      ...scope(call, asked),
      selection: phrases
        ? { kind: 'phrases', phrases }
        : { kind: 'filter', filter: filterOf(filter ?? {}), except },
      ...{ list, tags },
    })
    if (!done.matched)
      return nothing(call, words, [asked.domain ?? own(call)], ['ranked', 'paid', 'gap'])
    const { matched, saved, refused, refusedTotal } = done
    return {
      data: { matched, saved, refused, refusedTotal },
      link: addresses.sitePaths.keywords,
    }
  },
})

export const domains = area(
  'domains',
  { de: 'Domains', en: 'Domains' },
  {
    tools: [
      tool(
        {
          name: 'domains_get',
          title: { de: 'Domain ansehen', en: 'Look at a domain' },
          text: {
            de: 'Alles Gespeicherte zu einer beliebigen Domain, der eigenen oder einer fremden: Traffic, Keywords, Chancen, Rankings, Marktumfeld, Verlauf und Datenstand. pages: ihre stärksten Seiten. rivals: Domains, die für dieselben Keywords ranken. Kostenlos. Fehlt etwas, nennt missing den Grund. second_source: Daten eines zweiten Anbieters. history zeigt den Jahresvergleich, domains_history die Änderungen zwischen zwei Tagen.',
            en: 'What is saved about any domain, the own or another one: traffic, keywords, chances, rankings, market, history and the state of the data. Start here for "how is this domain doing". pages: its strongest pages. rivals: domains that rank for the same keywords. Free, new data starts with domains_preview. missing tells why something is empty. second_source: data of a second supplier, if one is connected. domains_keywords lists keywords, backlinks_get answers questions about links. history compares years, domains_history shows changes between two days.',
          },
        },
        {
          view: {
            ...{ summary, overview, opportunities, rankings, market, history, status },
            ...{ pages, rivals, second_source: secondDomain },
          },
        },
      ),
      tool(
        {
          name: 'domains_keywords',
          title: { de: 'Keywords einer Domain', en: 'Keywords of a domain' },
          text: {
            de: 'Wofür eine Domain bei Google rankt, mit Filtern nach Position, Volumen, Bewegung und Seite. Kostenlos aus gespeicherten Daten.',
            en: 'What a domain ranks for in Google, filtered by position, volume, movement and page. Free, from saved data. For the keywords the website manages itself use keywords_list. domains_save with action keywords takes results over.',
          },
        },
        { view: { list: keywords, page: pageKeywords, history: course } },
      ),
      tool(
        {
          name: 'domains_history',
          title: { de: 'Domain über die Zeit', en: 'Domain over time' },
          text: {
            de: 'Zeitreihen, Änderungen zwischen zwei Tagen, frühere Abrufe und gespeicherte Listen einer Domain. Für den Jahresvergleich nimm domains_get mit history.',
            en: 'Series of figures, what changed between two days, earlier fetches and saved lists of a domain. Use changes to explain why traffic rose or fell. Free, from saved data. For year-on-year comparisons use domains_get with history.',
          },
        },
        { view: { trends, changes, timeline, snapshots, snapshot } },
      ),
      tool(
        {
          name: 'domains_compare',
          title: { de: 'Domains vergleichen', en: 'Compare domains' },
          text: {
            de: 'recent zeigt deine letzten Domains. modules zeigt den Datenstand. figures vergleicht bis zu 20 Domains nebeneinander, saved listet, zu welchen Domains Daten gespeichert sind. checks und check: Prüfungen von bis zu 1.000 Domains und Seiten mit wenigen Kennzahlen. checked: alle geprüften Domains einmal mit ihren neuesten Kennzahlen. candidates: bekannte Domains, die sich prüfen lassen. Kostenlos.',
            en: 'recent lists your last domains. modules shows their saved parts. figures compares up to 20 domains side by side. saved: the domains that have saved data. checks: stored bulk checks of up to 1,000 domains and pages, check: one of them by its number, to sort and filter. checked: every checked domain once with its newest figures and lists. candidates: known domains worth a check, by source. Free. New bulk checks start with domains_preview, action check. For the confirmed competitors of the website use competitors_get.',
          },
        },
        {
          view: {
            ...{
              figures: compare,
              saved: list,
              recent,
              modules,
              checks: checks.list,
              check: checks.view,
            },
            ...{ checked: checks.checked, candidates: checks.candidates },
          },
        },
      ),
      tool(
        {
          name: 'domains_save',
          title: { de: 'Keywords und Massenprüfungen speichern', en: 'Save keywords and bulk checks' },
          text: {
            de: 'Übernimmt Daten beliebiger Domains, ohne etwas zu kaufen. keywords: Keywords einer Domain in die Keywords der Website, einzeln oder jeden Treffer eines Filters. Rankings danach mit rankings_track beobachten. check: eine Prüfung von bis zu 1.000 Domains und Seiten aus Werten, die schon gekauft sind. Kostenlos.',
            en: 'Keeps data about any domain without buying anything. keywords: takes keywords of a domain over into the keywords of the website, by name or as every match of a filter. Saving a known keyword again changes nothing but its list and tags. To watch rankings use rankings_track afterwards. check: stores a check of up to 1,000 domains and pages from figures that were bought already. Free.',
          },
        },
        { action: { keywords: save, check: checks.saved } },
      ),
      domainPreview,
    ],
    rest: [file, remove, restore, ...checks.trashAndFiles, ...marketImports('domains')],
    through: lastList(words),
  },
)
