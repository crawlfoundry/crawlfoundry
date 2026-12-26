import { WorkspaceId, type OrganizationId } from '@crawlfoundry/contracts/access'
import { answerSources, citedSites } from '@crawlfoundry/contracts/ai-tools-report'
import { aiModules, type CheckPage } from '@crawlfoundry/contracts/domain-checks'
import { checkResult, type CheckResults } from '@crawlfoundry/contracts/domain-check-result'
import { belongsTo } from '@crawlfoundry/contracts/market-snapshots'
import { visibilityQuestions, type Database, type Principal } from '@crawlfoundry/database'
import { domainCheckService } from './domain-checks.ts'
import { columnsOf, flag, flags, iso, pagesOf } from './export-columns.ts'
import { exportSource, organizationOf, type ExportSource } from './exports.ts'
import { Fault } from './fault.ts'
import { z } from 'zod'

// One check of the AI tools with everything it stored, for programs and for files. Both know only
// its number. The app reads the same pages and turns them into the same result.

export async function readAiCheck(db: Database, actor: Principal, team: OrganizationId, number: number) {
  const checks = domainCheckService(db, () => undefined)
  const { home, shared } = await db.read(actor, async (tx) => ({
    home: await visibilityQuestions.checkHome(tx, team, number),
    shared: await visibilityQuestions.checkShared(tx, team, number),
  }))
  const site = home === null ? null : WorkspaceId.parse(home)
  const entry = await checks.entry(actor, team, { number, site })
  if (entry.kind === 'links') throw new Fault('not_found')
  const modules = entry.modules ?? {}
  if (Object.keys(modules).length && !shared) throw new Fault('not_shared')
  const pages: CheckPage[] = []
  for (const module of aiModules)
    for (let page = 1; page <= (modules[module]?.pages ?? 0); page++)
      pages.push(await checks.page(actor, team, { number, module, page }))
  const result = checkResult(entry, pages)
  // The raw answers leave after 183 days, their figures stay.
  const expired = !result && pages.some(({ body }) => body === null)
  return { entry, result: result?.kind === 'links' ? null : result, expired }
}

type Row = {
  question: string
  assistant: string
  model: string | null
  at: number | null
  volume: number | null
  cited: boolean | null
  sites: string[]
  answer: string | null
}
const column = columnsOf<Row>()
const columns = [
  column('question', ['Frage', 'Question'], 'text', (r) => r.question),
  column('assistant', ['Assistent', 'Assistant'], 'text', (r) => r.assistant),
  column('model', ['Modell', 'Model'], 'text', (r) => r.model),
  column('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => r.at && iso(r.at)),
  column('searches', ['Suchen im Monat', 'Searches a month'], 'number', (r) => r.volume),
  column('cited', ['Domain verlinkt', 'Domain cited'], 'text', (r) => flag(r.cited), flags),
  column('sources', ['Quellen', 'Sources'], 'text', (r) => r.sites.join('\n')),
  column('answer', ['Antwort', 'Answer'], 'text', (r) => r.answer),
]
type Live = CheckResults['prompt']['answers'][number]
const live = (question: string, domain: string | null) => (row: Live) => ({
  ...{ question, assistant: row.engine, model: row.model ?? null, at: row.at ?? null, volume: null },
  cited: domain ? row.sources.some((source) => belongsTo(source.domain, domain)) : null,
  ...{ sites: answerSources([row]).map((source) => source.domain), answer: row.answer },
})
function rowsOf(result: Awaited<ReturnType<typeof readAiCheck>>['result']): Row[] {
  if (result?.kind === 'prompt') {
    const { answers, question, domain } = result.data
    return answers.map(live(question, domain))
  }
  if (result?.kind === 'mentions') {
    const { report, domain } = result.data
    return report.rows.map((row) => ({
      ...{ question: row.question, assistant: row.engine, model: null, at: row.seen ?? null },
      ...{ volume: row.volume, answer: row.answer, sites: citedSites(row) },
      cited: row.sources.some((source) => belongsTo(source.domain, domain)),
    }))
  }
  if (result?.kind !== 'brand') return []
  const { answers, questions, domain } = result.data
  return (['known', 'facts', 'tone', 'advice'] as const).flatMap((about) =>
    answers[about].map(live(questions[about], domain)),
  )
}
export const aiCheckExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'ai_visibility.check',
    level: 'organization',
    filter: z.strictObject({ check: z.int().positive() }),
    open: ({ actor, owner, filter: { check } }) => ({
      file: 'ai-check-' + check,
      columns,
      pages: pagesOf(async function* () {
        yield rowsOf((await readAiCheck(db, actor, organizationOf(owner), check)).result)
      }),
    }),
  }),
]
