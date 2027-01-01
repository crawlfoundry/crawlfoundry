import { marketImports } from './market-import.ts'
import type { z } from 'zod'
import {
  CheckExportInput,
  DomainsInput,
  LinkChangesInput,
  LinkExportInput,
  SecondFileInput,
  LinkPackages,
  sample,
  SingleLinksInput,
  SourcesInput,
  TableInput,
  UnlinkedInput,
  VerificationInput,
} from '@crawlfoundry/contracts/agent/backlinks'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import { partOf } from '@crawlfoundry/contracts/agent/market'
import { BacklinkQuery, type BacklinkTableName } from '@crawlfoundry/contracts/backlinks'
import type { CheckTable } from '../check-rows.ts'
import { backlinkGaps } from './competitors.ts'
import { wrong } from './execute.ts'
import { asFile } from './items.ts'
import {
  adopt,
  cancel,
  checkedRows,
  checkEntry,
  checkList,
  linkCheck,
  partNames,
  removeCheck,
  restoreCheck,
} from './link-domain-checks.ts'
import {
  addImport,
  fetched,
  fetches,
  flagMany,
  flagOne,
  imports,
  removeImport,
  removeList,
  restoreImport,
  restoreList,
  stateOf,
  verifications,
  verified,
  verify,
} from './link-records.ts'
import {
  anchors,
  changeQuery,
  changes,
  composition,
  domain,
  domains,
  group,
  history,
  linkedPages,
  links,
  sourceQuery,
  sources,
  summary,
  tableQuery,
  unlinked,
  unlinkedQuery,
  type Asked,
} from './link-views.ts'
import { exported, fileOf, lastList, own, written, type FileWay } from './market.ts'
import { lostTasks } from './link-tasks.ts'
import { backlinkPreview, teamCheckPreview, linkTerms } from './market-purchases.ts'
import { purchaseService, area, capability, tool, type Call } from './registry.ts'
import { secondLinks } from './second-source.ts'

// ---------------------------------------------------------------- files
const files = {
  second_source: fileOf(SecondFileInput, (call, { domain = own(call), ...rest }) => ({
    domain,
    ...rest,
  })),
  domains: fileOf(DomainsInput, tableFile('domains')),
  links: fileOf(SingleLinksInput.omit({ referrer: true, anchor: true }), tableFile('links')),
  anchors: fileOf(TableInput, tableFile('anchors')),
  pages: fileOf(TableInput, tableFile('pages')),
  changes: fileOf(LinkChangesInput, changeQuery),
  sources: fileOf(SourcesInput, sourceQuery),
  unlinked_pages: fileOf(UnlinkedInput, unlinkedQuery),
  verification: fileOf(VerificationInput, (_, { id, result }) => ({ id, state: stateOf(result) })),
} satisfies Record<z.output<typeof LinkExportInput>['type'], FileWay>
function tableFile(table: BacklinkTableName) {
  return (call: Call, asked: Asked) => {
    // The file names its table by its own kind.
    const query: Record<string, unknown> = { ...tableQuery(table)(call, asked) }
    delete query.table
    return query
  }
}
const file = capability({
  id: 'backlinks.export',
  right: 'read',
  title: { de: 'Backlinks als Datei', en: 'Backlinks as a file' },
  text: {
    de: 'Eine Liste als CSV, Excel oder JSON mit denselben Filtern wie die Liste.',
    en: 'One list as CSV, Excel or JSON with the filters of the list.',
  },
  input: LinkExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/backlinks/export' },
  example: { type: 'domains', format: 'csv', domain },
  async run(call, { type, ...given }) {
    const kind = 'backlinks.' + type
    if (type === 'second_source') return { data: await written(call, kind, files[type], given) }
    return exported(call, kind, files[type], given, group, given.domain ?? own(call))
  },
})
// Files of a connection belong to a website, so this one has no twin at the organization.
const checkFile = capability({
  id: 'backlinks.export_domain_check',
  right: 'read',
  title: { de: 'Prüfung als Datei', en: 'Check as a file' },
  text: {
    de: 'Alle Zeilen eines Teils einer Prüfung als CSV, Excel oder JSON.',
    en: 'All rows of one part of a check as CSV, Excel or JSON.',
  },
  input: CheckExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/domain-checks/{check}/export' },
  example: { check: sample.check, part: 'linking_domains' },
  async run(call, { check, part = 'linking_domains', format }) {
    const module = partNames[part]
    if (module === 'linkTotals') throw wrong('part', 'invalid_value')
    await linkCheck(call, check)
    const filter: CheckTable = { number: check, module }
    return { data: await asFile(call, 'backlinks.domain_check', format, filter) }
  },
})

// Saved, but not for this connection.
const listState = (state: 'fresh' | 'stale' | 'never' | 'withheld') =>
  state === 'withheld' ? ('not_shared' as const) : state

const packages = capability({
  id: 'backlinks.packages',
  right: 'read',
  title: { de: 'Preise der Linkpakete', en: 'Backlink package prices' },
  text: {
    de: 'Zeigt Stand und Höchstpreis je Paket. Du kannst aktuelle Listen kostenlos nutzen.',
    en: 'Shows dates and ceilings per package. Current lists are reused for free.',
  },
  input: BacklinkQuery.pick({ domain: true }).partial(),
  output: LinkPackages,
  rest: { method: 'GET', path: '/backlinks/packages' },
  example: {},
  async run(call, { domain = own(call) }) {
    const payer = call.as('backlinks', 'buy')
    const states = await purchaseService(call.purchases).backlinkPackages(
      call.actor,
      call.site.id,
      domain,
    )
    return {
      data: {
        domain,
        packages: states.map((item) => ({
          ...{ id: item.id, day: item.date, state: listState(item.state), running: item.running },
          unavailable: item.unavailable,
          maximumCents: payer ? item.maximumCents : null,
          parts: item.parts.map(({ date: day, module, state, failure, maximumCents, ...part }) => ({
            ...{ ...part, day, part: partOf[module], state: listState(state) },
            maximumCents: payer ? maximumCents : null,
            failure: failure && { reason: failure.reason, at: instant(failure.at) },
          })),
        })),
      },
    }
  },
})

export const backlinks = area(
  'backlinks',
  { de: 'Backlinks', en: 'Backlinks' },
  {
    tools: [
      tool(
        {
          name: 'backlinks_get',
          title: { de: 'Backlinks ansehen', en: 'Look at the backlinks' },
          text: {
            de: 'Linkprofil einer beliebigen Domain: Übersicht mit Bewertung und nächstem Schritt, Verlauf, Zusammensetzung, gespeicherte Listen, Importe und Prüfungen. second_source: Links eines zweiten Anbieters. Kostenlos.',
            en: 'Link profile of any domain: summary with a score and what helps next, history and composition. Also the saved lists, imports, link checks and the checks of other domains. second_source: links of a second supplier. Start with summary for "how good are our links". Free, from saved data. backlinks_list lists domains and links.',
          },
        },
        {
          view: {
            summary,
            packages,
            check_terms: linkTerms,
            history,
            composition,
            fetches,
            imports,
            verifications,
            domain_checks: checkList.site,
            domain_check: checkEntry.site,
            second_source: secondLinks,
          },
        },
      ),
      tool(
        {
          name: 'backlinks_list',
          title: { de: 'Links auflisten', en: 'List links' },
          text: {
            de: 'Verlinkende Domains, einzelne Links, Linktexte, verlinkte Seiten, Neues und Verlorenes, alle Quellen oder Seiten ohne Links. Kostenlos.',
            en: 'Linking domains, single links, anchor texts, linked pages, what came and went (changes), all sources together or pages without links (unlinked). fetched, verified and checked read the rows of a saved list, a link check or a check of another domain. Free, from saved data.',
          },
        },
        {
          view: {
            domains,
            gaps: backlinkGaps,
            links,
            anchors,
            pages: linkedPages,
            changes,
            sources,
            unlinked,
            fetched,
            verified,
            checked: checkedRows.site,
          },
        },
      ),
      tool(
        {
          name: 'backlinks_save',
          title: { de: 'Backlinks bewerten und übernehmen', en: 'Judge and take over backlinks' },
          text: {
            de: 'Speichert, was zu den Links der Website gehört. flag: verlinkende Domains als wichtig oder ignoriert vormerken, mit Notiz. import: einen exportierten Linkbericht der Search Console einlesen. check_adopt: die Listen einer Prüfung übernehmen, ohne neu zu kaufen, check_cancel: eine laufende Prüfung stoppen. lost_tasks: verlorene Links als Aufgaben. Kostenlos.',
            en: 'Saves what belongs to the links of the website. flag: marks linking domains as important or ignored, with a note. Ignored ones leave the profile and the link gaps, nothing changes on the web and nothing is disavowed. import: a link report somebody exported from the Search Console. The first call only counts, send preview: false to save. check_adopt: copies the lists of a check of another domain into this website, without buying again. check_cancel: stops a running check. backlinks_get with view domain_checks lists them. lost_tasks: tasks for domains whose link went away. Free.',
          },
        },
        {
          action: {
            flag: flagMany,
            import: addImport,
            check_adopt: adopt,
            check_cancel: cancel.site,
            lost_tasks: lostTasks,
          },
        },
      ),
      tool(
        {
          name: 'backlinks_verify',
          title: { de: 'Links prüfen', en: 'Check links' },
          text: {
            de: 'Prüft kostenlos im Hintergrund, ob gespeicherte Links noch stehen.',
            en: 'Checks in the background whether saved links still exist, the strongest ones if you name none. Free. runs_get follows it by runId, backlinks_list with view verified and id shows the result.',
          },
        },
        verify,
      ),
      backlinkPreview,
    ],
    rest: [
      ...[flagOne, file, removeList, restoreList, removeImport, restoreImport, checkFile],
      ...[removeCheck.site, restoreCheck.site, teamCheckPreview],
      ...[checkList, checkEntry, checkedRows, cancel, removeCheck, restoreCheck].map(({ team }) => team),
      ...marketImports('backlinks'),
    ],
    through: lastList(group),
  },
)
