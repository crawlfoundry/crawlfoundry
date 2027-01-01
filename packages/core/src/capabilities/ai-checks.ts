import {
  CheckFile,
  CheckInput,
  CheckQuestions,
  CheckQuestionsInput,
  CheckResult,
  Checks,
  ChecksInput,
  CheckStopped,
  sample,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  answerSources,
  brandReport,
  brandTable,
  citedSites,
  firstMention,
  matchesQuestion,
  questionCitation,
  sourceMap,
} from '@crawlfoundry/contracts/ai-tools-report'
import { QuestionFinding, type StoredAnswer } from '@crawlfoundry/contracts/ai-tools'
import type { CheckResults } from '@crawlfoundry/contracts/domain-check-result'
import { placeOf, type CheckEntry } from '@crawlfoundry/contracts/domain-checks'
import { belongsTo } from '@crawlfoundry/contracts/market-snapshots'
import { addresses, exportService, exportSources, Fault, readAiCheck, trashService } from '../index.ts'
import { domainCheckService } from '../domain-checks.ts'
import { z } from 'zod'
import { AiBody } from '@crawlfoundry/contracts/domain-check-result'
import { aiModules, CheckPageQuery } from '@crawlfoundry/contracts/domain-checks'
import { pages, slice } from './paging.ts'
import { capability, tool, type Call } from './registry.ts'

// Checks of the AI tools. They belong to the organization and work for any domain or brand.

type Team = Call<'organization'>
type Result = z.infer<typeof CheckResult>
const checksOf = ({ db }: Team) => domainCheckService(db, () => undefined)
const teamOf = ({ connection }: Team) => connection.organizationId
const checkSize = 25
const kindOf = ({ kind }: CheckEntry) => {
  if (kind === 'links') throw new Fault('not_found')
  return kind
}
const headOf = (entry: CheckEntry) => {
  const { topic, question, brand } = entry.asked
  const place = placeOf(entry.market)
  return {
    ...{ check: entry.number, kind: kindOf(entry), state: entry.state, domain: entry.domain },
    ...{ market: place?.market ?? null, language: place?.language ?? null },
    askedAt: instant(entry.createdAt),
    about: [topic, question, brand].find((part) => typeof part === 'string') ?? '',
  }
}

const list = capability({
  id: 'ai_visibility.checks',
  reach: 'organization',
  right: 'read',
  paged: true,
  title: { de: 'KI-Prüfungen', en: 'AI checks' },
  text: {
    de: 'Frühere Prüfungen aus Prompt Explorer, KI-Checker und Marken-Check, neueste zuerst.',
    en: 'Earlier checks of the prompt explorer, the AI checker and the brand check, newest first.',
  },
  input: ChecksInput,
  output: Checks,
  rest: { method: 'GET', path: '/ai-checks' },
  untrusted: ['items.about'],
  example: { kind: 'prompt' },
  async run(call, { kind, websiteId }) {
    const site = call.connection.sites.find(({ id }) => id === websiteId)?.id ?? null
    if (websiteId && !site) throw new Fault('not_found')
    // Link checks share the list and belong to another area, so each kind is read on its own.
    const kinds = kind ? [kind] : (['mentions', 'brand', 'prompt'] as const)
    const found = await Promise.all(
      kinds.map((one) =>
        pages(
          { ...call.page, after: null, limit: Number(call.page.after ?? 0) + call.page.limit },
          checkSize,
          (page) => checksOf(call).list(call.actor, teamOf(call), { kind: one, page, site }),
          checkSize,
        ),
      ),
    )
    const all = found.flatMap(({ items }) => items).sort((a, b) => b.number - a.number)
    const total = found.reduce((sum, part) => sum + part.total, 0)
    const start = Number(call.page.after ?? 0)
    const items = all.slice(start, start + call.page.limit)
    const end = start + items.length
    return {
      data: { items: items.map(headOf) },
      ...{ total, next: end < total && items.length ? String(end) : null, source: 'purchased' },
      asOf: items[0]?.createdAt,
    }
  },
})

function excerptOf(answer: string | null, brand: string | null, length: number) {
  if (answer === null) return null
  // The place is one of the cleaned text, close enough to begin a little before the name.
  const at = brand ? firstMention(answer, brand) : -1
  const start = answer.length > length ? Math.max(0, at - 80) : 0
  return answer.slice(start, start + length)
}
function promptOf({ answers, brand, domain }: CheckResults['prompt'], length: number): Result['prompt'] {
  const table = brandTable(answers, brand)
  return {
    assistants: answers.map((row, i) => ({
      ...{ assistant: row.engine, model: row.model ?? null, answered: row.answer !== null },
      brandPlace: table.own?.places[i] || null,
      cited:
        domain && row.answer !== null
          ? row.sources.some((source) => belongsTo(source.domain, domain))
          : null,
      excerpt: excerptOf(row.answer, brand, length),
      sources: citedSites(row).slice(0, 5),
    })),
    otherBrands: table.others.slice(0, 10).map(({ name, named }) => ({ name, assistants: named })),
    sources: answerSources(answers)
      .slice(0, 10)
      .map(({ domain, count }) => ({ domain, answers: count })),
  }
}
function questionSources(row: StoredAnswer, limit: number, sources = citedSites(row)) {
  return {
    sources: sources.slice(0, limit),
    ...(row.answerTruncated && { answerTruncated: true as const }),
    ...((row.sourcesTruncated || sources.length > limit) && { sourcesTruncated: true as const }),
  }
}
function mentionsOf({ report, domain }: CheckResults['mentions']): Result['mentions'] {
  const map = sourceMap(report.rows, domain)
  return {
    ...{ found: report.total, read: report.rows.length, cited: map.own.cited, place: map.rank },
    websites: map.sites.slice(0, 10).map(({ domain, own, cited, reach }) => ({
      ...{ domain, own, answers: cited, reachPercent: reach === null ? null : Math.round(reach * 100) },
    })),
    ownPages: map.pages.slice(0, 10),
    gaps: map.gaps.slice(0, 15).flatMap((i) => {
      const row = map.questions[i]
      return row
        ? {
            question: row.question,
            ...findingOf(row),
            volume: row.volume,
            ...(row.volumeKind && {
              aiRequests: row.aiRequests ?? null,
              aiRequestsReason: row.aiRequestsReason ?? (row.aiRequests ? null : ('unknown' as const)),
            }),
            volumeKind:
              row.engine === 'google' ? ('google_searches' as const) : ('ai_estimate' as const),
            ...questionSources(row, 3),
            ...(row.monthKeys && { months: row.months, monthKeys: row.monthKeys }),
          }
        : []
    }),
  }
}
function brandOf(data: CheckResults['brand']): Result['brand'] {
  const { engines, matrix, mistakes, themes, mood } = brandReport(data)
  const quotes = (voices: (typeof themes)[number]['praise']) =>
    voices.slice(0, 3).map(({ engine, quote }) => ({ assistant: engine, quote }))
  return {
    assistants: engines.map((assistant) => {
      const row: NonNullable<Result['brand']>['assistants'][number] = {
        ...{ assistant, known: null, facts: null, tone: null },
        ...{ recommendedPlace: null, namedBefore: [] },
      }
      for (const { cells } of matrix) {
        const result = cells.find(({ engine }) => engine === assistant)?.result
        if (result?.kind === 'known') row.known = result.verdict
        if (result?.kind === 'facts') row.facts = { right: result.right, wrong: result.wrong.length }
        if (result?.kind === 'tone') row.tone = result.verdict
        if (result?.kind === 'advice') {
          row.recommendedPlace = result.place || null
          row.namedBefore = result.before
        }
      }
      return row
    }),
    wrongFacts: mistakes.map(({ label, value, said }) => ({
      ...{ fact: label, correct: value },
      said: said.map(({ engine, text }) => ({ assistant: engine, text })),
    })),
    themes: themes.slice(0, 8).map(({ name, praise, criticism }) => ({
      ...{ name, praise: quotes(praise), criticism: quotes(criticism) },
    })),
    web: mood && {
      ...{ total: mood.total, positive: mood.positive, neutral: mood.neutral, negative: mood.negative },
      sources: mood.sites.slice(0, 10).map(({ domain, count }) => ({ domain, answers: count })),
    },
  }
}
const one = capability({
  id: 'ai_visibility.check',
  reach: 'organization',
  right: 'read',
  title: { de: 'Eine KI-Prüfung', en: 'One AI check' },
  text: {
    de: 'Das ausgewertete Ergebnis einer Prüfung: wer genannt wird, welche Quellen zählen, was falsch dargestellt ist und wo die Domain fehlt.',
    en: 'The evaluated result of one check: who is named, which sources count, what is told wrong and where the domain is missing.',
  },
  input: CheckInput,
  output: CheckResult,
  rest: { method: 'GET', path: '/ai-checks/{check}' },
  untrusted: [
    'about',
    'prompt.assistants.model',
    'prompt.assistants.excerpt',
    'prompt.otherBrands.name',
    'brand.assistants.namedBefore',
    'brand.wrongFacts',
    'brand.themes',
    'mentions.gaps',
    'mentions.ownPages',
    'prompt.assistants.sources',
  ],
  example: { check: sample.check },
  async run(call, { check }) {
    const { entry, result, expired } = await readAiCheck(call.db, call.actor, teamOf(call), check)
    const kind = kindOf(entry)
    const length = call.channel === 'mcp' ? 600 : 4000
    return {
      data: {
        ...{ ...headOf(entry), kind, reason: entry.reason },
        prompt: result?.kind === 'prompt' ? promptOf(result.data, length) : null,
        mentions: result?.kind === 'mentions' ? mentionsOf(result.data) : null,
        brand: result?.kind === 'brand' ? brandOf(result.data) : null,
      },
      asOf: entry.createdAt,
      source: 'purchased',
      missing: result ? [] : [{ fields: [kind], reason: expired ? 'expired' : 'not_measured' }],
    }
  },
})
function findingOf({ brandStatus, brandReason, mentioned, competitors }: QuestionFinding) {
  return { brandStatus, brandReason, mentioned, competitors }
}
const questions = capability({
  id: 'ai_visibility.check_questions',
  reach: 'organization',
  right: 'read',
  paged: true,
  title: { de: 'Fragen zum Thema', en: 'Questions about a topic' },
  text: {
    de: 'Fragen nach Markennennung und Wettbewerber filtern. Ohne Antwort bleibt die Nennung offen, ohne Quellen der Link.',
    en: 'Filter questions by brand status and competitor. Missing text leaves mentions unknown, missing sources leave links unknown.',
  },
  input: CheckQuestionsInput,
  output: CheckQuestions,
  rest: { method: 'GET', path: '/ai-checks/{check}/questions' },
  untrusted: ['items.question', 'items.sources'],
  example: { check: sample.topicCheck },
  async run(call, { check, ...filter }) {
    const { entry, result, expired } = await readAiCheck(call.db, call.actor, teamOf(call), check)
    if (entry.kind !== 'mentions') throw new Fault('not_found')
    const data = result?.kind === 'mentions' ? result.data : null
    const { items, total, next } = slice(
      call.page,
      data?.report.rows.filter((row) => matchesQuestion(row, filter)) ?? [],
    )
    return {
      data: {
        ...(data?.report.skipped !== undefined && { skipped: data.report.skipped }),
        items: items.map((row) => {
          const sources = citedSites(row)
          return {
            question: row.question,
            platform: row.engine,
            ...findingOf(row),
            volume: row.volume,
            ...(row.volumeKind && {
              aiRequests: row.aiRequests ?? null,
              aiRequestsReason: row.aiRequestsReason ?? (row.aiRequests ? null : ('unknown' as const)),
            }),
            volumeKind:
              row.engine === 'google' ? ('google_searches' as const) : ('ai_estimate' as const),
            cited: data ? questionCitation(row, data.domain) : null,
            ...questionSources(row, 10, sources),
          }
        }),
      },
      total,
      next,
      asOf: entry.createdAt,
      source: 'purchased',
      missing: data ? [] : [{ fields: ['items'], reason: expired ? 'expired' : 'not_measured' }],
    }
  },
})

const answerPage = capability({
  id: 'ai_visibility.check_page',
  reach: 'organization',
  right: 'read',
  title: { de: 'Vollständige KI-Antworten', en: 'Full answers of an AI check' },
  text: {
    de: 'Lies eine Seite der Prüfung mit allen Quellen. Beginne mit Seite 1.',
    en: 'One complete page including sources. Start at page 1. One page per assistant for live answers.',
  },
  input: CheckInput.extend({ module: z.enum(aiModules), page: CheckPageQuery.shape.page }),
  output: z.strictObject({
    body: AiBody.nullable(),
    findings: z.array(QuestionFinding).optional(),
    pages: z.int().nonnegative(),
    day: z.iso.date(),
  }),
  rest: { method: 'GET', path: '/ai-checks/{check}/pages/{module}/{page}' },
  untrusted: ['body'],
  example: { check: sample.check, module: 'promptAnswers', page: 1 },
  async run(call, { check, module, page }) {
    const { entry, pages } = await readAiCheck(call.db, call.actor, teamOf(call), check)
    const found = pages.find((item) => item.module === module && item.page === page)
    if (!found) throw new Fault('not_found')
    return {
      data: {
        body: AiBody.nullable().parse(found.body),
        ...(found.findings && { findings: found.findings }),
        pages: entry.modules?.[module]?.pages ?? 0,
        day: found.day,
      },
      asOf: entry.createdAt,
      source: 'purchased',
    }
  },
})

const cancel = capability({
  id: 'ai_visibility.check_cancel',
  reach: 'organization',
  right: 'run',
  idempotent: true,
  title: { de: 'KI-Prüfung stoppen', en: 'Stop an AI check' },
  text: {
    de: 'Stoppt eine laufende Prüfung. Schon gesendete Abrufe werden noch bezahlt und gespeichert.',
    en: 'Stops a running check. Requests already sent are still paid and saved.',
  },
  input: CheckInput,
  output: CheckStopped,
  rest: { method: 'POST', path: '/ai-checks/{check}/cancel' },
  example: { check: sample.runningCheck },
  async run(call, { check }) {
    const { entry } = await readAiCheck(call.db, call.actor, teamOf(call), check)
    const running = entry.state === 'running'
    if (running)
      try {
        await checksOf(call).stop(call.actor, teamOf(call), check)
      } catch (error) {
        // Somebody stopped it before. The worker ends it with the request under way.
        if (!(error instanceof Fault && error.code === 'conflict')) throw error
      }
    return { data: { check, stopped: running } }
  },
})
const kind = 'ai_visibility.check'
const remove = capability({
  id: 'ai_visibility.check_delete',
  reach: 'organization',
  right: 'delete',
  title: { de: 'KI-Prüfung löschen', en: 'Delete an AI check' },
  text: {
    de: 'Legt eine Prüfung für 30 Tage in den Papierkorb. Der Beleg des Kaufs bleibt.',
    en: 'Puts a check into the trash for 30 days. The receipt of the purchase stays.',
  },
  input: CheckInput,
  output: Deleted,
  rest: { method: 'DELETE', path: '/ai-checks/{check}' },
  untrusted: ['label'],
  example: { check: sample.spareCheck },
  async run(call, { check }) {
    const trash = trashService(call.db).organization
    const [entry] = await trash.put(call.actor, teamOf(call), { kind, items: [String(check)] })
    if (!entry) throw new Fault('not_found')
    const { item: id, label, expiresAt } = entry
    return { data: { id, trashId: entry.id, kind, label, restorableUntil: instant(expiresAt) } }
  },
})
const restore = capability({
  id: 'ai_visibility.check_restore',
  reach: 'organization',
  right: 'write',
  title: { de: 'KI-Prüfung zurückholen', en: 'Restore an AI check' },
  text: {
    de: 'Holt eine gelöschte Prüfung aus dem Papierkorb zurück.',
    en: 'Brings a deleted check back from the trash.',
  },
  input: CheckInput,
  output: Restored,
  rest: { method: 'POST', path: '/ai-checks/{check}/restore' },
  untrusted: ['label'],
  example: { check: sample.deletedCheck },
  async run(call, { check }) {
    const trash = trashService(call.db).organization
    let cursor: string | undefined
    do {
      const page = await trash.list(call.actor, teamOf(call), {
        ...{ kinds: [kind], limit: 200, ...(cursor && { cursor }) },
      })
      const entry = page.items.find(({ item }) => item === String(check))
      if (entry) {
        await trash.restore(call.actor, teamOf(call), { ids: [entry.id] })
        return { data: { id: entry.item, kind, label: entry.label } }
      }
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    throw new Fault('not_found')
  },
})
const file = capability({
  id: 'ai_visibility.check_export',
  reach: 'organization',
  right: 'read',
  title: { de: 'KI-Prüfung als Datei', en: 'AI check as a file' },
  text: {
    de: 'Schreibt jede Antwort einer Prüfung mit ihren Quellen in eine Datei. Sie bleibt 24 Stunden abrufbar.',
    en: 'Writes every answer of a check with its sources into a file. It stays available for 24 hours.',
  },
  input: CheckFile,
  output: FileReady,
  rest: { method: 'GET', path: '/ai-checks/{check}/export' },
  example: { check: sample.check },
  async run(call, { format = 'csv', ...filter }) {
    const { db, actor, origin } = call
    const team = teamOf(call)
    const { id, name, rows, bytes, expiresAt } = await exportService(
      db,
      exportSources(db),
    ).organization.create(actor, team, { kind, format, filter })
    const url = addresses.appUrl(origin, `/api/v1/organizations/${team}/exports/${id}`)
    return { data: { id, name, format, rows, bytes, url, expiresAt: instant(expiresAt) } }
  },
})

export const checkTools = [
  tool(
    {
      name: 'ai_checks_get',
      title: { de: 'KI-Prüfungen', en: 'AI checks' },
      text: {
        de: 'Ergebnisse gekaufter Einzelprüfungen für beliebige Domains und Marken. list: frühere Prüfungen mit Nummer. check: ein Ergebnis. page: vollständige Antworten. export: Datei. questions: alle Fragen einer Themenprüfung. Bei questions und export nach brandStatus und competitor filtern. mentions nennt Fragen, bei denen eine Domain fehlt, brand das Bild einer Marke mit falschen Fakten, prompt die Antworten mehrerer Assistenten auf eine Frage. Kostenlos.',
        en: 'Results of single checks bought for any domain or brand, also without a website. list: earlier checks with their numbers. check: one evaluated result by its number. page: full answers. export: file. questions: all rows of a mentions check, with up to ten sources per row. Filter questions and export by brandStatus and competitor (domain). A check of kind mentions shows questions whose AI answers leave a domain out, brand shows how assistants describe a brand and which facts are wrong, prompt compares the answers of several assistants to one question. Free. For the watched questions of a website use ai_visibility_get.',
      },
    },
    { view: { list, check: one, questions, page: answerPage, export: file } },
  ),
]
export const checkRest = [cancel, remove, restore]
