import {
  OrganizationRunQuery,
  type Run,
  type RunKind,
  type RunState,
} from '@crawlfoundry/contracts/runs'
import type { ExportLocale } from '@crawlfoundry/contracts/exports'
import type { Database } from '@crawlfoundry/database'
import { cursorPages, type ExportColumn, exportSource, organizationOf } from './exports.ts'
import { runService } from './runs.ts'

type Names<K extends string> = Record<K, Record<ExportLocale, string>>
const kinds: Names<RunKind> = {
  audit: { de: 'Site Audit', en: 'Site audit' },
  metrics: { de: 'Keyword-Kenndaten', en: 'Keyword metrics' },
  serp: { de: 'Suchergebnisse', en: 'Search results' },
  tracking: { de: 'Rankings', en: 'Rankings' },
  domainSnapshot: { de: 'Domain-Daten', en: 'Domain data' },
  marketLinks: { de: 'Linkdaten', en: 'Link data' },
  visibility: { de: 'KI-Sichtbarkeit', en: 'AI visibility' },
  localVolume: { de: 'Suchvolumen je Ort', en: 'Search volume by place' },
  companyBrief: { de: 'Text über die Firma', en: 'Text about the company' },
  reviewAnswer: { de: 'Antwort auf eine Rezension', en: 'Answer to a review' },
  websiteAnalysis: { de: 'Auswertung der Website', en: 'Website analysis' },
  answerLab: { de: 'KI-Such-Labor', en: 'AI search lab' },
  contentComparison: { de: 'Content-Vergleich', en: 'Content comparison' },
  studyWording: { de: 'Texte der Tiefenanalyse', en: 'Texts of the deep analysis' },
  area: { de: 'Lokale Rankings', en: 'Local rankings' },
  discovery: { de: 'Keyword-Recherche', en: 'Keyword research' },
  agent: { de: 'Agent', en: 'Agent' },
  domainCheck: { de: 'Domainprüfung', en: 'Domain check' },
  linkCheck: { de: 'Linkprüfung', en: 'Link check' },
}
const states: Names<RunState> = {
  queued: { de: 'Wartet', en: 'Waiting' },
  running: { de: 'Läuft', en: 'Running' },
  completed: { de: 'Fertig', en: 'Finished' },
  partial: { de: 'Teilweise geliefert', en: 'Partly delivered' },
  failed: { de: 'Fehlgeschlagen', en: 'Failed' },
  unresolved: { de: 'Ungeklärt', en: 'Unresolved' },
  cancelled: { de: 'Abgebrochen', en: 'Cancelled' },
}
const origins: Names<Run['origin']> = {
  manual: { de: 'Person', en: 'Person' },
  schedule: { de: 'Zeitplan', en: 'Schedule' },
  automatic: { de: 'Automatisch', en: 'Automatic' },
}
const time = (at: number | null) => (at === null ? null : new Date(at).toISOString())
const euros = (cents: number | null) => (cents === null ? null : cents / 100)

const columns: ExportColumn<Run>[] = [
  { key: 'id', label: { de: 'Kennung', en: 'ID' }, kind: 'text', width: 38, value: (run) => run.id },
  {
    key: 'kind',
    label: { de: 'Art', en: 'Kind' },
    kind: 'text',
    value: (run) => run.kind,
    shown: (run, locale) => kinds[run.kind][locale],
  },
  {
    key: 'subject',
    label: { de: 'Worum es geht', en: 'About' },
    kind: 'text',
    width: 32,
    value: (run) => run.subject,
  },
  {
    key: 'site_id',
    label: { de: 'Website-Kennung', en: 'Website ID' },
    kind: 'text',
    width: 38,
    value: (run) => run.workspaceId,
  },
  {
    key: 'state',
    label: { de: 'Zustand', en: 'State' },
    kind: 'text',
    value: (run) => run.state,
    shown: (run, locale) => states[run.state][locale],
  },
  { key: 'reason', label: { de: 'Grund', en: 'Reason' }, kind: 'text', value: (run) => run.reason },
  {
    key: 'origin',
    label: { de: 'Ausgelöst durch', en: 'Started by' },
    kind: 'text',
    value: (run) => run.origin,
    shown: (run, locale) => run.connection?.client ?? origins[run.origin][locale],
  },
  {
    key: 'connection',
    label: { de: 'Verbindung', en: 'Connection' },
    kind: 'text',
    value: (run) => run.connection?.client ?? null,
  },
  {
    key: 'started_at',
    label: { de: 'Beginn', en: 'Started' },
    kind: 'date',
    value: (run) => time(run.createdAt),
  },
  {
    key: 'finished_at',
    label: { de: 'Ende', en: 'Ended' },
    kind: 'date',
    value: (run) => time(run.finishedAt),
  },
  {
    key: 'maximum_eur',
    label: { de: 'Höchstpreis (EUR)', en: 'Maximum (EUR)' },
    kind: 'number',
    value: (run) => euros(run.cost.maximumCents),
  },
  {
    key: 'charged_eur',
    label: { de: 'Abrechnung oder Budgetverbrauch (EUR)', en: 'Charge or budget used (EUR)' },
    kind: 'number',
    value: (run) => euros(run.cost.chargedCents),
  },
  {
    key: 'supplier_usd',
    label: { de: 'Eigenes Lieferantenkonto (USD)', en: 'Own supplier account (USD)' },
    kind: 'number',
    value: ({ cost: { supplierUsd } }) => (supplierUsd?.actual ? Number(supplierUsd.actual) : null),
  },
]

// All orders and runs of the organization, with the filters of the list.
export const runExports = (db: Database, mayBuy?: (area: NonNullable<Run['area']>) => boolean) => {
  const { organization } = runService(db)
  return [
    exportSource({
      kind: 'automation.runs',
      level: 'organization',
      filter: OrganizationRunQuery.omit({ limit: true, cursor: true, ownConnection: true }),
      open: ({ actor, owner, filter }) => ({
        file: 'runs',
        columns,
        // Keep the reference to a second measurement even when its price is private.
        json: (run: Run) =>
          run.second && actor.kind !== 'session' && !(run.area && mayBuy?.(run.area))
            ? { ...run, second: { ...run.second, maximumCents: null, chargedCents: null } }
            : run,
        pages: cursorPages(async (cursor) => {
          const page = await organization.list(actor, organizationOf(owner), {
            ...filter,
            limit: 200,
            ...(cursor && { cursor }),
          })
          if (actor.kind !== 'session') {
            for (const run of page.items) {
              if (run.area && mayBuy?.(run.area)) continue
              run.cost = {
                maximumCents: null,
                chargedCents: null,
                reservedCents: null,
                supplierUsd: null,
              }
            }
          }
          return page
        }),
      }),
    }),
  ]
}
