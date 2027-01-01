import { z } from 'zod'
import {
  BrandJudgement,
  brandQuestions,
  LiveAnswer,
  StoredAnswers,
  WebMood,
  type BrandAnswers,
  type BrandQuestion,
} from './ai-tools.ts'
import type { BacklinkCheck } from './backlink-check.ts'
import { questionFinding, type CheckedQuestion } from './ai-tools-report.ts'
import { MarketLinks, type MarketLink } from './documents.ts'
import { AiCheck, type CheckEntry, type CheckKind, type CheckPage } from './domain-checks.ts'
import type { LinkReport } from './link-report.ts'
import { LinkReportDocument } from './market-reports.ts'

// The one seam between the frame of the tools and their views. The worker stores the
// bodies below, `checkResult` turns the pages of a check into what a view shows, and
// a view gets nothing else. Rights, price, purchase, history and empty states belong
// to the frame. Links keep the documents a website uses, so a free copy fits as it is.
const about = { domain: z.string().nullable(), date: z.iso.date() }
export const AiBody = z.discriminatedUnion('kind', [
  z.strictObject({ ...about, kind: z.literal('storedAnswers'), stored: StoredAnswers }),
  // One page per engine.
  z.strictObject({ ...about, kind: z.literal('liveAnswer'), answer: LiveAnswer }),
  z.strictObject({ ...about, kind: z.literal('brandJudgement'), judgement: BrandJudgement }),
  z.strictObject({ ...about, kind: z.literal('webMood'), mood: WebMood }),
])
export type AiBody = z.infer<typeof AiBody>

export type CheckResults = {
  links: BacklinkCheck
  mentions: {
    report: Omit<StoredAnswers, 'rows'> & { rows: CheckedQuestion[] }
    domain: string
    topic: string
  }
  brand: BrandAnswers & { missingUncharged?: true }
  prompt: { answers: LiveAnswer[]; question: string; brand: string | null; domain: string | null }
}
export type CheckResult = { [K in CheckKind]: { kind: K; data: CheckResults[K] } }[CheckKind]

const brandPages = {
  known: 'brandKnown',
  facts: 'brandFacts',
  tone: 'brandTone',
  advice: 'brandAdvice',
} as const satisfies Record<BrandQuestion, string>

// The start of a list can move between two pages, which repeats a row.
const once = <T>(rows: T[], key: (row: T) => string) => [
  ...new Map(rows.map((row) => [key(row), row])).values(),
]

type Stored = Pick<CheckPage, 'module' | 'page' | 'day' | 'total' | 'body' | 'findings'>
type Asked = Pick<CheckEntry, 'kind' | 'domain' | 'asked'> & Partial<Pick<CheckEntry, 'cost'>>

// Null when the part every view needs is missing: nothing arrived yet, or the raw rows
// left after 183 days. The frame says which of the two it is.
export function checkResult(check: Asked, pages: readonly Stored[]): CheckResult | null {
  const held = (module: string) =>
    pages
      .filter((page) => page.module === module && page.body !== null)
      .toSorted((a, b) => a.page - b.page)
  if (check.kind === 'links') return links(check.domain, pages, held)

  const bodies = (module: string) => held(module).map((page) => AiBody.parse(page.body))
  const answers = (module: string) =>
    bodies(module).flatMap((body) => (body.kind === 'liveAnswer' ? [body.answer] : []))
  if (check.kind === 'mentions') {
    const body = bodies('storedAnswers')[0]
    const findings = held('storedAnswers')[0]?.findings
    const domain = check.domain
    if (body?.kind !== 'storedAnswers' || !domain) return null
    const rows = body.stored.rows.map((row, i) => ({
      ...row,
      ...(findings?.[i] ?? questionFinding(row, domain)),
    }))
    return {
      kind: 'mentions',
      data: {
        report: { ...body.stored, rows },
        domain,
        topic: z.string().parse(check.asked.topic),
      },
    }
  }
  if (check.kind === 'prompt') {
    const { question, brand } = AiCheck.options[2]
      .pick({ question: true, brand: true })
      .parse({ question: check.asked.question, brand: check.asked.brand ?? null })
    const rows = answers('promptAnswers')
    return rows.length
      ? { kind: 'prompt', data: { answers: rows, question, brand, domain: check.domain } }
      : null
  }
  const { brand, questions, facts } = check.asked
  const asked = AiCheck.options[1]
    .pick({ brand: true, questions: true, facts: true })
    .parse({ brand, questions, facts })
  const judgement = bodies('brandJudgement')[0]
  const mood = bodies('webMood')[0]
  const data: CheckResults['brand'] = {
    ...asked,
    ...(check.cost?.missingUncharged && { missingUncharged: true as const }),
    engines: AiCheck.options[1].shape.engines.optional().parse(check.asked.engines),
    domain: check.domain,
    answers: {
      known: answers(brandPages.known),
      facts: answers(brandPages.facts),
      tone: answers(brandPages.tone),
      advice: answers(brandPages.advice),
    },
    judgement: judgement?.kind === 'brandJudgement' ? judgement.judgement : null,
    mood: mood?.kind === 'webMood' ? mood.mood : null,
  }
  return data.mood || brandQuestions.some((question) => data.answers[question].length > 0)
    ? { kind: 'brand', data }
    : null
}

function links(
  domain: string | null,
  pages: readonly Stored[],
  held: (module: string) => Stored[],
): CheckResult | null {
  const report = <T extends LinkReport['type']>(module: T) => {
    const found = held(module)
    if (!found.length) return undefined
    const rows = found.flatMap((page) => {
      const { report } = LinkReportDocument.parse(page.body)
      return report.type === module
        ? (report.rows as Extract<LinkReport, { type: T }>['rows'][number][])
        : []
    })
    return { rows, total: found.at(-1)!.total }
  }
  const list = (module: 'links' | 'lostLinks') => {
    const found = held(module)
    if (!found.length) return undefined
    const all = found.flatMap((page): MarketLink[] => MarketLinks.parse(page.body).links)
    const rows = once(all, (link) => JSON.stringify([link.from, link.to, link.anchor, link.type]))
    return { rows, total: Math.max(found.at(-1)!.total ?? 0, rows.length) }
  }
  const whole = <T>(part: { rows: T[]; total: number | null } | undefined, key: (row: T) => string) => {
    if (!part) return undefined
    const rows = once(part.rows, key)
    return { rows, total: Math.max(part.total ?? 0, rows.length) }
  }
  const totals = report('linkTotals')?.rows[0]
  const days = pages.filter((page) => page.body !== null).map((page) => page.day)
  if (!domain || !days.length) return null
  return {
    kind: 'links',
    data: {
      domain,
      // The oldest part, so the view never claims a newer state than it has.
      date: days.toSorted()[0]!,
      totals,
      history: report('linkHistory')?.rows,
      referrers: whole(report('referrers'), (row) => row.domain),
      links: list('links'),
      lost: list('lostLinks'),
      anchors: whole(report('anchors'), (row) => row.anchor ?? ''),
      pages: whole(report('linkPages'), (row) => row.url),
    },
  }
}
