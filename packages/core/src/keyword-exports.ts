import { isQuestion } from '@crawlfoundry/contracts/question-text'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { answerLimit, nextOffset } from '@crawlfoundry/contracts/keyword-answer'
import { CandidateFilter, RunNumber } from '@crawlfoundry/contracts/keyword-discovery'
import {
  BulkFilter,
  type KeywordRow,
  largestPage,
  type LocalVolumeState,
  type Statistics,
} from '@crawlfoundry/contracts/keywords'
import type { ResearchRow } from '@crawlfoundry/contracts/research'
import {
  keywordDiscovery as store,
  keywords,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { exportSource, siteOf, type ExportColumn, type ExportSource } from './exports.ts'
import { candidateFilter, toCandidate } from './keyword-discovery-enrich.ts'
import { currentRun } from './keyword-discovery-runs.ts'
import { keywordStages } from './keyword-catalog.ts'
import { moduleQuery } from './modules.ts'

// The keyword table and a research as files (exports.ts). Every page checks in one
// transaction the access and whether its bought figures may leave the product.

type Kind = ExportColumn<unknown>['kind']
type Words = readonly [de: string, en: string]
const word = (
  names: Partial<Record<string, Words>>,
  code: string | null | undefined,
  locale: 'de' | 'en',
) => (code == null ? null : (names[code]?.[locale === 'de' ? 0 : 1] ?? code))
const columnsOf =
  <R>() =>
  (
    key: string,
    [de, en]: Words,
    kind: Kind,
    width: number,
    value: ExportColumn<R>['value'],
    names?: Partial<Record<string, Words>>,
  ): ExportColumn<R> => ({
    key,
    label: { de, en },
    kind,
    width,
    value,
    ...(names && {
      shown: (row: R, locale: 'de' | 'en') => {
        const code = value(row)
        return typeof code === 'string' ? word(names, code, locale) : code
      },
    }),
  })
const iso = (at: number | null | undefined) => (at == null ? null : new Date(at).toISOString())

const intents = {
  informational: ['Wissen', 'Informational'],
  navigational: ['Marke', 'Brand'],
  commercial: ['Vergleich', 'Comparison'],
  transactional: ['Kauf', 'Purchase'],
} as const
const sources = {
  manual: ['Eigene Eingabe', 'Manual input'],
  file: ['Eigene CSV-Datei', 'Your CSV file'],
  csv: ['Eigene CSV-Datei', 'Your CSV file'],
  provider: ['Datenabruf', 'Data retrieval'],
  autocomplete: ['Autocomplete', 'Autocomplete'],
  search_console: ['Search Console', 'Search Console'],
  audit: ['Site Audit', 'Site audit'],
  domains: ['Domainanalyse', 'Domain analysis'],
  ai_answers: ['KI-Fragen', 'AI questions'],
  ideas: ['Keyword-Ideen', 'Keyword ideas'],
} as const
const stages = {
  backlog: ['Backlog', 'Backlog'],
  researched: ['Recherchiert', 'Researched'],
  in_progress: ['In Arbeit', 'In progress'],
  published: ['Veröffentlicht', 'Published'],
  archived: ['Archiviert', 'Archived'],
} as const
const levels = { high: ['Hoch', 'High'], medium: ['Mittel', 'Medium'], low: ['Niedrig', 'Low'] } as const
const devices = { desktop: ['Computer', 'Desktop'], mobile: ['Handy', 'Mobile'] } as const
const yesNo = { yes: ['Ja', 'Yes'], no: ['Nein', 'No'] } as const
const flag = (value: boolean) => (value ? 'yes' : 'no')
const localStates = {
  value: ['Vorhanden', 'Available'],
  none: ['Kein lokaler Wert', 'No local value'],
  omitted: ['Nur ähnliche Schreibweise', 'Similar spelling only'],
  open: ['Nicht abgerufen', 'Not loaded'],
  refused: ['Nicht abrufbar', 'Cannot be requested'],
} as const satisfies Record<LocalVolumeState, Words>

type Figures = Pick<Statistics, 'volume' | 'difficulty' | 'competition' | 'intent' | 'cpc'>
function figureColumns<R>(
  figures: (row: R) => Figures | null | undefined,
  at: (row: R) => number | null,
  searches?: (row: R) => number | null | undefined,
) {
  const column = columnsOf<R>()
  return [
    column(
      'volume',
      ['Suchvolumen im Monat', 'Monthly searches'],
      'number',
      22,
      (r) => figures(r)?.volume ?? searches?.(r) ?? null,
    ),
    column(
      'difficulty',
      ['Schwierigkeit', 'Difficulty'],
      'number',
      15,
      (r) => figures(r)?.difficulty ?? null,
    ),
    column(
      'competition',
      ['Wettbewerb', 'Competition'],
      'number',
      14,
      (r) => figures(r)?.competition ?? null,
    ),
    column(
      'intent',
      ['Suchintention', 'Search intent'],
      'text',
      16,
      (r) => figures(r)?.intent ?? null,
      intents,
    ),
    column('cpc', ['Klickpreis', 'Cost per click'], 'number', 14, (r) => {
      const cpc = figures(r)?.cpc
      return cpc ? cpc.minor / 100 : null
    }),
    column('currency', ['Währung', 'Currency'], 'text', 11, (r) => figures(r)?.cpc?.currency ?? null),
    column('metrics_at', ['Kennzahlen vom', 'Figures from'], 'date', 20, (r) => iso(at(r))),
  ]
}
type Local = ResearchRow['local']
function localColumns<R>(local: (row: R) => Local) {
  const column = columnsOf<R>()
  return [
    column(
      'local_volume',
      ['Suchvolumen am Ort', 'Searches in the place'],
      'number',
      22,
      (r) => local(r)?.volume ?? null,
    ),
    column(
      'local_state',
      ['Stand am Ort', 'State in the place'],
      'text',
      18,
      (r) => local(r)?.state ?? null,
      localStates,
    ),
    column('local_at', ['Ort gemessen am', 'Place measured'], 'date', 20, (r) =>
      iso(local(r)?.observedAt),
    ),
  ]
}

function demandColumns<R extends Pick<KeywordRow, 'aiRequests' | 'citations'>>() {
  const column = columnsOf<R>()
  return [
    column(
      'ai_requests',
      ['KI-Anfragen, geschätzt', 'AI requests, estimated'],
      'number',
      24,
      (r) => r.aiRequests?.estimate ?? null,
    ),
    column(
      'ai_month',
      ['Monat', 'Month'],
      'text',
      12,
      (r) => iso(r.aiRequests?.observedAt)?.slice(0, 7) ?? null,
    ),
    column(
      'cited_in',
      ['Zitiert in', 'Cited in'],
      'text',
      22,
      (r) => r.citations?.map((c) => c.engine).join(' | ') || null,
    ),
    column(
      'citation_place',
      ['Platz', 'Place'],
      'text',
      14,
      (r) => r.citations?.map((c) => c.place).join(' | ') || null,
    ),
    column(
      'citation_date',
      ['Stand', 'Observed'],
      'text',
      30,
      (r) => r.citations?.map((c) => iso(c.observedAt)?.slice(0, 10)).join(' | ') || null,
    ),
  ]
}
const saved = columnsOf<KeywordRow>()
// stages: the names of the board columns, also of those a website added.
const keywordColumns = (stages: Partial<Record<string, Words>>) => [
  saved('keyword', ['Keyword', 'Keyword'], 'text', 34, (r) => r.phrase),
  saved(
    'question',
    ['Frage', 'Question'],
    'text',
    12,
    (r) => flag(isQuestion(r.phrase, r.language)),
    yesNo,
  ),
  saved('topic', ['Thema', 'Topic'], 'text', 20, (r) => r.topic),
  saved('target_page', ['Zielseite', 'Target page'], 'text', 34, (r) => r.targetPage ?? null),
  saved('status', ['Status', 'Status'], 'text', 16, (r) => r.status ?? null, stages),
  saved('priority', ['Priorität', 'Priority'], 'text', 12, (r) => r.priority ?? null, levels),
  saved('note', ['Notiz', 'Note'], 'text', 34, (r) => r.note ?? null),
  saved('lists', ['Listen', 'Lists'], 'text', 24, (r) => r.lists.join(' | ')),
  saved('tags', ['Tags', 'Tags'], 'text', 24, (r) => (r.tags ?? []).join(' | ')),
  saved('market', ['Land', 'Country'], 'text', 10, (r) => r.market),
  saved('language', ['Sprache', 'Language'], 'text', 10, (r) => r.language),
  saved('device', ['Gerät', 'Device'], 'text', 12, (r) => r.device, devices),
  saved('location', ['Ort', 'Place'], 'text', 18, (r) => r.location),
  saved(
    'tracked',
    ['In Rankings beobachtet', 'Tracked in rankings'],
    'text',
    22,
    (r) => flag(r.tracked),
    yesNo,
  ),
  ...figureColumns<KeywordRow>(
    (r) => r.metrics?.value,
    (r) => r.metrics?.observedAt ?? null,
    (r) => r.volume,
  ),
  saved(
    'metrics_source',
    ['Quelle der Kennzahlen', 'Source of the figures'],
    'text',
    22,
    (r) => r.metrics?.source ?? null,
    sources,
  ),
  ...localColumns<KeywordRow>((r) => r.local),
  saved('position', ['Position', 'Position'], 'number', 11, (r) => r.position?.organic ?? null),
  saved(
    'previous_position',
    ['Position davor', 'Position before'],
    'number',
    16,
    (r) => r.previous?.organic ?? null,
  ),
  saved('url', ['Gefundene Seite', 'Ranking page'], 'text', 34, (r) => r.position?.url ?? null),
  saved(
    'depth',
    ['Gemessen bis Platz', 'Measured down to'],
    'number',
    18,
    (r) => r.position?.depth ?? null,
  ),
  saved('position_at', ['Position vom', 'Position from'], 'date', 20, (r) =>
    iso(r.position?.observedAt),
  ),
  ...demandColumns<KeywordRow>(),
  saved('source', ['Herkunft', 'Origin'], 'text', 18, (r) => r.source, sources),
  saved('source_at', ['Übernommen am', 'Added on'], 'date', 20, (r) => iso(r.adoptedAt)),
]
const found = columnsOf<ResearchRow>()
const researchColumns = [
  found('keyword', ['Keyword', 'Keyword'], 'text', 34, (r) => r.phrase),
  found('question', ['Fragewort', 'Question word'], 'text', 14, (r) => r.question),
  ...demandColumns<ResearchRow>(),
  found('sources', ['Quellen', 'Sources'], 'text', 26, (r) => r.sources.join(' | ')),
  found('saved', ['Gespeichert', 'Saved'], 'text', 13, (r) => flag(r.saved), yesNo),
  ...figureColumns<ResearchRow>(
    (r) => r.metrics,
    (r) => r.metrics?.measuredAt ?? null,
  ),
  ...localColumns<ResearchRow>((r) => r.local),
  found(
    'opportunity',
    ['Chance (0 bis 100)', 'Opportunity (0 to 100)'],
    'number',
    20,
    (r) => r.opportunity,
  ),
  found('position', ['Position', 'Position'], 'number', 11, (r) => r.position?.position ?? null),
  found('url', ['Gefundene Seite', 'Ranking page'], 'text', 34, (r) => r.position?.url ?? null),
]

async function* savedKeywords(db: Database, actor: Principal, site: WorkspaceId, filter: BulkFilter) {
  let revision: string | number | undefined
  for (let page = 1, left = true; left; page++) {
    const part = await moduleQuery('keywords', db, actor, site, z.custom<Part>(), async (tx, s) => {
      const query = { ...filter, order: 'phrase', desc: false, page, size: largestPage } as const
      await keywords.exportingQuestions(tx)
      const { items, total } = await keywords.library(tx, s, query)
      const ids = items.map(({ id }) => id)
      if (ids.length && !(await keywords.rankingExportAllowed(tx, s, ids))) throw new Fault('forbidden')
      return { rows: items, revision: s.revision, more: page * largestPage < total }
    })
    // A change between two pages could drop or repeat a keyword.
    if (revision !== undefined && revision !== part.revision) throw new Fault('conflict')
    revision = part.revision
    left = part.more
    yield part.rows
  }
}
type Part = { rows: KeywordRow[]; revision: string | number; more: boolean }

const ResearchFilter = z.strictObject({ run: RunNumber, ...CandidateFilter.shape })
async function* candidates(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { run: number, ...filter }: z.output<typeof ResearchFilter>,
) {
  let offset: number | null = 0
  while (offset !== null) {
    const from: number = offset
    const query = {
      ...candidateFilter({ ...filter, sort: 'phrase', desc: false }),
      pageSize: answerLimit,
      offset: from,
    }
    const part: { rows: ResearchRow[]; next: number | null } = await currentRun(
      db,
      actor,
      site,
      number,
      z.custom<{ rows: ResearchRow[]; next: number | null }>(),
      async (tx, s, run) => {
        await keywords.exportingQuestions(tx)
        const { rows, total } = await store.candidatePage(tx, s.site, run, query)
        // As in the download of the page, only the figures of single keywords can be withheld.
        const allowed = await keywords.discoveryExportKeys(
          tx,
          s,
          run.id,
          rows.map((row) => row.key),
        )
        if (rows.length && !allowed.size) throw new Fault('forbidden')
        return {
          rows: rows.filter((row) => allowed.has(row.key)).map(toCandidate),
          next: nextOffset(from, rows.length, total),
        }
      },
    )
    offset = part.next
    yield part.rows
  }
}

export const keywordExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'keywords.list',
    filter: BulkFilter,
    async open({ actor, owner, filter }) {
      const site = siteOf(owner)
      const board = await keywordStages(db, actor, site)
      const named = board.stages.flatMap(({ key, name }) =>
        name === null ? [] : [[key, [name, name]] as const],
      )
      return {
        file: 'keywords',
        columns: keywordColumns({ ...stages, ...Object.fromEntries(named) }),
        pages: savedKeywords(db, actor, site, filter),
      }
    },
  }),
  exportSource({
    kind: 'research.keywords',
    filter: ResearchFilter,
    open: ({ actor, owner, filter }) => ({
      file: 'research-' + filter.run,
      columns: researchColumns,
      pages: candidates(db, actor, siteOf(owner), filter),
    }),
  }),
]
