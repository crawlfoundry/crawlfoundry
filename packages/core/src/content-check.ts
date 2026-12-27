import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CheckAddress,
  CheckText,
  ContentCheck,
  type RuleHint,
  type TextCheck,
} from '@crawlfoundry/contracts/agent/content'
import { assessPage, assessText, quoteAt, textBlocks } from '@crawlfoundry/contracts/content-signals'
import { ruleVersion, type Rule } from '@crawlfoundry/contracts/evidence'
import {
  content,
  evidence,
  knowledge,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { optional } from './content.ts'
import { factConflicts, type Fact } from './content-facts.ts'
import { moduleQuery } from './modules.ts'
import { readAddress } from './page-address.ts'

// Checks a text or an own page without storing it. Every value is counted, none is a
// forecast. Facts are compared word by word, so a person decides what is right.

type Check = TextCheck['check']
// The rules of the SEO knowledge for checks that failed. The server owns that corpus.
export type RulePort = (failed: Check[]) => RuleHint[]
type Input = { text: string; title: string; keyword: string; language: 'de' | 'en' | undefined }

const names = {
  ctSentence: { check: 'sentences', limit: 22 },
  ctParagraph: { check: 'paragraphs', limit: 120 },
  ctStructure: { check: 'subheadings', limit: 1 },
  ctTermTitle: { check: 'keyword_in_title', limit: null },
  ctTermIntro: { check: 'keyword_in_intro', limit: null },
  ctLinks: { check: 'link_texts', limit: null },
} as const satisfies Record<string, { check: Check; limit: number | null }>

async function confirmed(tx: Tx, s: Scope, keyword: string) {
  const rows = await optional(tx, s, 'knowledge', (part) => knowledge.facts(part, s, 100, keyword))
  if (!rows) return undefined
  let brand: string | undefined
  const facts = rows.value.flatMap(({ id, title, updatedAt, body }): Fact[] => {
    if (body.kind === 'note') return [{ documentId: id, title, updatedAt, text: body.content }]
    brand = body.brand
    const text = [body.brand, body.offer, body.audience, body.tone].filter(Boolean).join('\n')
    return [{ documentId: id, title, updatedAt, text }]
  })
  return { facts, brand }
}

const Assessed = ContentCheck.omit({ address: true, findings: true, rules: true })
function assess(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  { text, title, keyword, language }: Input,
) {
  return moduleQuery('content', db, actor, workspace, Assessed, async (tx, s) => {
    const locale = language ?? ((await content.place(tx, s)).language === 'de' ? 'de' : 'en')
    const result = assessText(text, title, keyword, locale)
    const blocks = textBlocks(text)
    const known = await confirmed(tx, s, keyword)
    const checks: TextCheck[] = []
    const unmeasured: Check[] = []
    for (const { label, value, pass } of result.checks) {
      const { check, limit } = names[label]
      if (pass === null) unmeasured.push(check)
      else
        checks.push({
          check,
          passed: pass,
          value: value === null ? null : Math.round(value * 10) / 10,
          limit,
        })
    }
    return {
      workspaceId: s.site,
      words: result.count,
      passed: result.passed,
      total: result.total,
      checks,
      unmeasured,
      unproven: result.unlinkedNumbers.slice(0, 50).map((paragraph) => {
        const block = blocks[paragraph - 1] ?? ''
        return { paragraph, quote: quoteAt(block, Math.max(0, block.search(/\p{N}/u))) }
      }),
      conflicts: known ? factConflicts(blocks, known.facts, known.brand) : [],
      facts: known?.facts.length ?? null,
    }
  })
}
const failed = (checks: TextCheck[]) => checks.flatMap(({ check, passed }) => (passed ? [] : [check]))

export async function checkText(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CheckText,
  rules: RulePort,
) {
  const { text, title = '', keyword = '', language } = CheckText.parse(input)
  const result = await assess(db, actor, workspace, { text, title, keyword, language })
  return ContentCheck.parse({
    ...result,
    address: null,
    findings: [],
    rules: rules(failed(result.checks)),
  })
}

// Only pages of the own website. The worker reads the page (page-address.ts), so this
// needs the right to change the website and leaves nothing behind.
export async function checkAddress(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CheckAddress,
  rules: RulePort,
) {
  const { url, keyword = '' } = CheckAddress.parse(input)
  const page = await readAddress(db, actor, workspace, 'content', url, {
    allow: async (tx, s, host) => {
      const own = URL.parse((await evidence.origin(tx, s)).origin ?? 'https://' + s.domain)?.hostname
      const bare = (name: string | undefined) => name?.replace(/^www\./, '')
      if (bare(host) !== bare(own) && bare(host) !== bare(s.domain))
        throw new Fault('invalid_request', { fields: [{ path: 'url', issue: 'other_website' }] })
    },
  })
  if (!page?.text) throw new Fault('unavailable')
  const issues: Rule[] = page.issues ?? []
  const result = await assess(db, actor, workspace, {
    ...{ text: page.text, title: page.title, keyword, language: undefined },
  })
  const technical = assessPage(
    issues.map((rule) => ({ rule })),
    ruleVersion,
  )
  const checks = [
    ...(technical.checks ?? []).map((check) => ({ ...check, value: null, limit: null })),
    ...result.checks,
  ]
  return ContentCheck.parse({
    ...result,
    address: { url: page.url, title: page.title || null, readAt: Date.now() },
    checks,
    passed: checks.length - failed(checks).length,
    total: checks.length,
    findings: technical.ordered.map(({ rule }) => rule),
    rules: rules(failed(checks)),
  })
}
