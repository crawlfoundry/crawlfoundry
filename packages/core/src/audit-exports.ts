import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ExternalLinksQuery,
  FindingListQuery,
  LinkListQuery,
  PageListQuery,
  type AuditRef,
  type FindingRow,
  type PageList,
} from '@crawlfoundry/contracts/agent/audit'
import { ruleText } from '@crawlfoundry/contracts/audit-export'
import type { LinkFilter } from '@crawlfoundry/contracts/audit-insights'
import { pageAddress, Rule } from '@crawlfoundry/contracts/evidence'
import type { ExternalState } from '@crawlfoundry/contracts/external-links'
import { auditReader, type Database, type Principal } from '@crawlfoundry/database'
import {
  auditExternalLinks,
  auditFindingList,
  auditFindingPages,
  auditLinks,
  auditOverview,
  auditPages,
  readRun,
} from './audit-reader.ts'
import { exportAudit } from './audit-export.ts'
import { exportSource, siteOf, type ExportColumn, type ExportSource } from './exports.ts'
import { Fault } from './fault.ts'
import { allWindows } from './listing.ts'

// Lists of one run as files. The run is fixed before the first row, so a new run in between
// never mixes with it.
type Labels = readonly [de: string, en: string]
export const columns =
  <R>() =>
  (
    key: string,
    [de, en]: Labels,
    kind: ExportColumn<R>['kind'],
    width: number,
    value: ExportColumn<R>['value'],
    shown?: ExportColumn<R>['shown'],
  ): ExportColumn<R> => ({ key, label: { de, en }, kind, width, value, ...(shown && { shown }) })

const flag = (value: boolean | null | undefined) => (value == null ? null : value ? 'yes' : 'no')
const levels = {
  error: ['Fehler', 'Error'],
  warning: ['Warnung', 'Warning'],
  info: ['Hinweis', 'Notice'],
} as const
const states = {
  broken: ['Defekt', 'Broken'],
  redirect: ['Weiterleitung', 'Redirect'],
  unverified: ['Ohne eindeutige Antwort', 'No clear answer'],
  ok: ['Erreichbar', 'Reachable'],
  unchecked: ['Nicht geprüft', 'Not checked'],
} as const satisfies Record<ExternalState, Labels>

type Page = PageList['items'][number]
const page = columns<Page>()
const pageColumns = [
  page('path', ['Seite', 'Page'], 'text', 60, pageAddress),
  page('status', ['HTTP-Status', 'HTTP status'], 'number', 12, (r) => r.status ?? null),
  page('title', ['Seitentitel', 'Title'], 'text', 50, (r) => r.title ?? null),
  page('description', ['Beschreibung', 'Description'], 'text', 60, (r) => r.description ?? null),
  page('indexability', ['Indexierbarkeit', 'Indexability'], 'text', 16, (r) => r.indexability ?? null),
  page('findings', ['Befunde', 'Findings'], 'number', 10, (r) => r.findings ?? null),
  page('errors', ['Fehler', 'Errors'], 'number', 10, (r) => r.errors ?? null),
  page('incoming', ['Eingehende Links', 'Incoming links'], 'number', 16, (r) => r.incoming ?? null),
  page('outgoing', ['Ausgehende Links', 'Outgoing links'], 'number', 16, (r) => r.outgoing ?? null),
  page('depth', ['Klicktiefe', 'Click depth'], 'number', 12, (r) => r.depth ?? null),
  page('authority', ['Interne Stärke', 'Internal authority'], 'number', 16, (r) => r.authority ?? null),
  page('words', ['Wörter', 'Words'], 'number', 10, (r) => r.words ?? null),
  page('canonical', ['Canonical', 'Canonical'], 'text', 14, (r) => r.canonical ?? null),
  page('language', ['Sprache', 'Language'], 'text', 10, (r) => r.language ?? null),
  page(
    'schema',
    ['Strukturierte Daten', 'Structured data'],
    'text',
    30,
    (r) => r.schema?.join(', ') ?? null,
  ),
]
const pageFields = [
  ...(['status', 'title', 'description', 'indexability', 'findings', 'errors', 'incoming'] as const),
  ...(['outgoing', 'depth', 'authority', 'words', 'canonical', 'language', 'schema'] as const),
]

type Found = Pick<FindingRow, 'rule' | 'title' | 'severity' | 'fix'> & {
  path: string
  status: number | null
  count: number | null
  excepted: boolean
}
const finding = columns<Found>()
const findingColumns = [
  finding('path', ['Seite', 'Page'], 'text', 60, (r) => r.path),
  finding('status', ['HTTP-Status', 'HTTP status'], 'number', 12, (r) => r.status),
  finding(
    'rule',
    ['Befund', 'Finding'],
    'text',
    45,
    (r) => r.rule,
    (r, locale) => ruleText(r.rule, locale).title,
  ),
  finding(
    'severity',
    ['Schwere', 'Severity'],
    'text',
    12,
    (r) => r.severity,
    (r, locale) => levels[r.severity][locale === 'de' ? 0 : 1],
  ),
  finding('count', ['Vorkommen', 'Occurrences'], 'number', 12, (r) => r.count),
  finding('excepted', ['Ausnahme', 'Exception'], 'text', 12, (r) => flag(r.excepted)),
  finding('fix', ['Nächster Schritt', 'Next step'], 'text', 80, (r) => r.fix),
]

type Link = z.infer<typeof auditReader.LinkStep>['rows'][number]
const link = columns<Link>()
const linkColumns = [
  link('source', ['Von', 'From'], 'text', 55, (r) => pageAddress(r.source)),
  link('target', ['Nach', 'To'], 'text', 55, (r) => pageAddress(r.target)),
  link('anchor', ['Linktext', 'Link text'], 'text', 40, (r) => r.anchor),
  link('placement', ['Bereich', 'Placement'], 'text', 14, (r) => r.placement),
  link('nofollow', ['Nofollow', 'Nofollow'], 'text', 10, (r) => flag((r.flags & 1) > 0)),
  link('status', ['Status des Ziels', 'Target status'], 'number', 14, (r) => r.status),
  link('count', ['Vorkommen', 'Occurrences'], 'number', 12, (r) => r.count),
]

type External = {
  url: string
  state: ExternalState
  status: number | null
  pages: number
  example: string | null
}
const external = columns<External>()
const externalColumns = [
  external('url', ['Adresse', 'Address'], 'text', 70, (r) => r.url),
  external(
    'state',
    ['Ergebnis', 'Result'],
    'text',
    22,
    (r) => r.state,
    (r, locale) => states[r.state][locale === 'de' ? 0 : 1],
  ),
  external('status', ['HTTP-Status', 'HTTP status'], 'number', 12, (r) => r.status),
  external('pages', ['Verlinkende Seiten', 'Linking pages'], 'number', 18, (r) => r.pages),
  external('example', ['Beispielseite', 'Example page'], 'text', 55, (r) => r.example),
]

const Brief = FindingListQuery.pick({ audit: true }).extend({ rule: Rule.optional() })

export function auditExports(db: Database): ExportSource[] {
  async function fixed(
    actor: Principal,
    site: WorkspaceId,
    audit: AuditRef,
    missing?: (reason: 'not_measured') => void,
  ) {
    try {
      return (await auditOverview(db, actor, site, { audit })).run.auditId
    } catch (error) {
      if (!missing || audit !== 'latest' || !(error instanceof Fault) || error.code !== 'not_found')
        throw error
      missing('not_measured')
      return null
    }
  }
  return [
    exportSource({
      kind: 'audit.pages',
      filter: PageListQuery.omit({ limit: true, offset: true, fields: true }),
      async open({ actor, owner, filter, missing }) {
        const site = siteOf(owner)
        const audit = await fixed(actor, site, filter.audit, missing)
        if (!audit) return { columns: pageColumns, pages: [] }
        const query = { ...filter, audit, fields: [...pageFields] }
        return {
          columns: pageColumns,
          pages: allWindows((range) => auditPages(db, actor, site, { ...query, ...range })),
        }
      },
    }),
    exportSource({
      kind: 'audit.findings',
      async markdown({ actor, owner, filter, locale }) {
        const parsed = Brief.safeParse(filter)
        if (!parsed.success)
          throw new Fault('invalid_request', { fields: [{ path: 'filter', issue: 'invalid_value' }] })
        const workspaceId = siteOf(owner)
        const auditId = await fixed(actor, workspaceId, parsed.data.audit)
        if (!auditId) throw new Fault('not_found')
        const report = await exportAudit(
          db,
          actor,
          { workspaceId, auditId },
          {
            format: 'markdown',
            locale,
            rule: parsed.data.rule,
          },
        )
        async function* body() {
          for await (const chunk of report.body) yield Buffer.from(chunk)
        }
        return { file: 'audit-findings', body: body(), rows: () => report.rows }
      },
      filter: FindingListQuery.omit({ limit: true, offset: true, sort: true, locale: true }).extend({
        // The pages of a single rule.
        rule: Rule.optional(),
      }),
      async open({ actor, owner, filter, locale, missing }) {
        const site = siteOf(owner)
        const id = await fixed(actor, site, filter.audit, missing)
        if (!id) return { columns: findingColumns, pages: [] }
        const { rule: only, ...rest } = filter
        const list = { ...rest, audit: id, locale }
        async function* pages() {
          const rules = allWindows((range) => auditFindingList(db, actor, site, { ...list, ...range }))
          for await (const portion of rules)
            for (const { rule, title, severity, fix } of portion.filter(
              (row) => !only || row.rule === only,
            ))
              for await (const rows of allWindows((range) =>
                auditFindingPages(db, actor, site, { audit: list.audit, rule, ...range }),
              ))
                yield rows.map(({ path, host, status, count, excepted }): Found => ({
                  ...{ rule, title, severity, fix, status, count, excepted },
                  path: pageAddress({ host, path }),
                }))
        }
        return { columns: findingColumns, pages: pages() }
      },
    }),
    exportSource({
      kind: 'audit.links',
      filter: z.strictObject(LinkListQuery.shape).omit({ limit: true, offset: true }),
      async open({ actor, owner, filter, missing }) {
        const site = siteOf(owner)
        const explicit = filter.pageId || filter.url
        const id = await fixed(actor, site, filter.audit, explicit ? undefined : missing)
        if (!id) return { columns: linkColumns, pages: [] }
        const query = { ...filter, audit: id }
        const { audit, placement, rel = 'all', pageId, url, search } = query
        async function* walked(rel: Exclude<LinkFilter, 'weak'>) {
          for (let start: number | null = 0; start !== null;) {
            const from: number = start
            const step = await readRun(
              db,
              actor,
              site,
              audit,
              'links',
              auditReader.LinkStep,
              ({ tx, s }) => auditReader.linksFrom(tx, s, audit, from, { placement, rel }),
            )
            yield step.rows
            start = step.next
          }
        }
        const narrow = pageId ?? url ?? search
        const pages =
          narrow || rel === 'weak'
            ? allWindows((range) => auditLinks(db, actor, site, { ...query, ...range }))
            : walked(rel)
        return { columns: linkColumns, pages }
      },
    }),
    exportSource({
      kind: 'audit.external_links',
      filter: ExternalLinksQuery.omit({ limit: true, offset: true, url: true }),
      async open({ actor, owner, filter, missing }) {
        const site = siteOf(owner)
        const audit = await fixed(actor, site, filter.audit, missing)
        if (!audit) return { columns: externalColumns, pages: [] }
        const query = { ...filter, audit }
        return {
          columns: externalColumns,
          pages: allWindows(async (range) => {
            const found = await auditExternalLinks(db, actor, site, { ...query, ...range })
            if (found.kind !== 'addresses') return { missing: 'not_measured' }
            const items = found.items.map(({ examples, ...row }) => ({
              ...row,
              example: examples[0]?.path ?? null,
            }))
            return { items, next: found.next }
          }, missing),
        }
      },
    }),
  ]
}
