import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  answerExportLimit,
  answerExportPage,
  AnswerExportQuery,
  type AnswerExportRow,
  type ResultCell,
  ResultQuery,
} from '@crawlfoundry/contracts/visibility-export'
import { CitationExportQuery, type CitationRow } from '@crawlfoundry/contracts/visibility-citations'
import { domainProfile, visibilityExport, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { columnsOf, flag, flags, iso, pagesOf, type Words } from './export-columns.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { moduleQuery } from './modules.ts'
import { exportCitations } from './visibility-citations.ts'
import { readAnswerExport } from './visibility-export.ts'
import { answerTable } from './visibility-results.ts'

// AI answers, the sources they link to and the table of questions against assistants as files. The
// first columns are named as in the files the page itself writes.

const origins = {
  api: ['Schnittstelle', 'API'],
  app: ['App', 'App'],
  search: ['Google-Suche', 'Google Search'],
  unknown: ['Unbekannt', 'Unknown'],
} as const satisfies Record<string, Words>
const states = {
  delivered: ['Geliefert', 'Delivered'],
  sending: ['Wird gesendet', 'Being sent'],
  ordered: ['Bestellt', 'Ordered'],
  failed: ['Fehlgeschlagen', 'Failed'],
  unresolved: ['Ungeklärt', 'Unresolved'],
} as const satisfies Record<string, Words>
const owners = {
  own: ['Eigene Website', 'Own website'],
  rival: ['Wettbewerber', 'Competitor'],
  other: ['Andere', 'Other'],
} as const satisfies Record<string, Words>
const lines = (list: string[] | null) => list?.join('\n') ?? null

const answer = columnsOf<AnswerExportRow>()
const answers = [
  answer('question', ['Frage', 'Question'], 'text', (r) => r.question),
  answer('provider', ['Assistent', 'Assistant'], 'text', (r) => r.provider),
  answer('model', ['Modell', 'Model'], 'text', (r) => r.model),
  answer('origin', ['Herkunft', 'Origin'], 'text', (r) => r.origin, origins),
  answer('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.at)),
  answer('state', ['Stand', 'State'], 'text', (r) => r.state, states),
  answer('reason', ['Grund', 'Reason'], 'text', (r) => r.reason),
  answer('mentioned', ['Marke genannt', 'Brand named'], 'text', (r) => flag(r.mentioned), flags),
  answer('brands', ['Genannte Marken', 'Named brands'], 'text', (r) => lines(r.brands)),
  answer('cited_links', ['Zitierte Links', 'Cited links'], 'text', (r) => lines(r.cited)),
  answer('read_links', ['Gelesene Links', 'Links read'], 'text', (r) => lines(r.read)),
  answer('answer', ['Antwort', 'Answer'], 'text', (r) => r.response),
]

type Cited = CitationRow & { all: number }
const cited = columnsOf<Cited>()
const citations = [
  cited('item', ['Seite oder Domain', 'Page or domain'], 'text', (r) => r.item),
  cited('domain', ['Domain', 'Domain'], 'text', (r) => r.domain),
  cited('owner', ['Gehört zu', 'Belongs to'], 'text', (r) => r.owner, owners),
  cited('answers', ['Antworten', 'Answers'], 'number', (r) => r.answers),
  cited('share_percent', ['Anteil in Prozent', 'Share in percent'], 'number', (r) =>
    r.all ? Math.round((1000 * r.answers) / r.all) / 10 : null,
  ),
  cited('questions', ['Fragen', 'Questions'], 'number', (r) => r.questions),
  cited(
    'change',
    ['Veränderung in Prozentpunkten', 'Change in percentage points'],
    'number',
    (r) => r.change,
  ),
  cited('last_seen', ['Zuletzt', 'Last seen'], 'date', (r) => iso(r.last)),
]

type Result = ResultCell & { question: string; topic: string | null }
const result = columnsOf<Result>()
const results = [
  result('question', ['Frage', 'Question'], 'text', (r) => r.question),
  result('topic', ['Thema', 'Topic'], 'text', (r) => r.topic),
  result('provider', ['Assistent', 'Assistant'], 'text', (r) => r.provider),
  result('model', ['Modell', 'Model'], 'text', (r) => r.model),
  result('origin', ['Herkunft', 'Origin'], 'text', (r) => r.origin, origins),
  result('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.observedAt)),
  result('mentioned', ['Marke genannt', 'Brand named'], 'text', (r) => flag(r.mentioned), flags),
  result(
    'mention_rank',
    ['Stelle der Nennung', 'Place of the mention'],
    'number',
    (r) => r.mentionRank ?? null,
  ),
  result('cited', ['Website zitiert', 'Website cited'], 'text', (r) => flag(r.cited), flags),
  result('cited_links', ['Zitierte Links', 'Cited links'], 'number', (r) => r.citations),
  result('read_links', ['Gelesene Links', 'Links read'], 'number', (r) => r.sources),
]

const checkSize = 5000
export function visibilityExports(db: Database): ExportSource[] {
  const measured = (actor: Principal, site: WorkspaceId) =>
    moduleQuery('visibility', db, actor, site, z.boolean(), async (tx, s) => {
      const { total } = await visibilityExport.outcomes(tx, s, { page: 1, upto: Date.now() })
      return total > 0
    })
  // Some providers forbid passing their answers on.
  const permit = (actor: Principal, site: WorkspaceId, ids: string[]) =>
    moduleQuery('visibility', db, actor, site, z.null(), async (tx, s) => {
      for (let from = 0; from < ids.length; from += checkSize) {
        const part = { kind: 'visibility' as const, ids: ids.slice(from, from + checkSize) }
        if (!(await domainProfile.exportDecision(tx, s, part)).allowed) throw new Fault('forbidden')
      }
      return null
    })
  return [
    exportSource({
      kind: 'ai_visibility.answers',
      filter: AnswerExportQuery.pick({ prompts: true, source: true }),
      open: ({ actor, owner, filter, missing }) => ({
        file: 'ai-answers',
        columns: answers,
        pages: pagesOf(async function* () {
          const site = siteOf(owner)
          let upto: number | undefined
          for (let page = 1; page <= answerExportLimit / answerExportPage; page++) {
            const part = await readAnswerExport(db, actor, site, { ...filter, page, upto })
            const filtered = filter.prompts || filter.source
            if (missing && !part.total && (!filtered || !(await measured(actor, site))))
              missing('not_measured')
            upto = part.upto
            // Only an answer can leave. A request without one has nothing to permit.
            await permit(
              actor,
              site,
              part.rows.flatMap((row) => (row.state === 'delivered' && row.id ? row.id : [])),
            )
            yield part.rows
            if (page * answerExportPage >= part.total) return
          }
        }),
      }),
    }),
    exportSource({
      kind: 'ai_visibility.citations',
      filter: CitationExportQuery,
      open: ({ actor, owner, filter, missing }) => ({
        file: filter.view === 'pages' ? 'ai-cited-pages' : 'ai-cited-domains',
        columns: citations,
        pages: pagesOf(async function* () {
          const found = await exportCitations(db, actor, siteOf(owner), filter)
          if (!found.allowed) throw new Fault('forbidden')
          if (missing && !found.answers && !(await measured(actor, siteOf(owner))))
            missing('not_measured')
          yield found.rows.map((row) => ({ ...row, all: found.answers }))
        }),
      }),
    }),
    exportSource({
      kind: 'ai_visibility.results',
      filter: ResultQuery,
      open: ({ actor, owner, filter, missing }) => ({
        file: 'ai-results',
        columns: results,
        pages: pagesOf(async function* () {
          const rows = await answerTable(db, actor, siteOf(owner), filter)
          await permit(
            actor,
            siteOf(owner),
            rows.map((row) => row.id),
          )
          if (missing && !rows.length && !(await measured(actor, siteOf(owner)))) missing('not_measured')
          yield rows
        }),
      }),
    }),
  ]
}
