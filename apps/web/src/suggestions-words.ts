import { ruleLimits } from '@crawlfoundry/contracts/audit-export'
import type { ReviewCard, ReviewEntry } from '@crawlfoundry/contracts/task-work'
import { advice } from './evidence.tsx'
import { dayRange, pagePath } from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

type Fact = ReviewCard['statement']
type Step = ReviewCard['steps'][number]

export const figure = (locale: Locale, value: number, digits = 0) =>
  value.toLocaleString(locale, { maximumFractionDigits: digits })
export const day = (locale: Locale, at: number) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)

// A rule says itself what is wrong, so it stands for the statement and its text is the evidence.
export function statementText(t: Translate, locale: Locale, fact: Fact) {
  if (fact.code === 'reviewLoss')
    return t(fact.code, { clicks: figure(locale, fact.clicks), before: figure(locale, fact.before) })
  return fact.code === 'reviewIssue' ? issueTitle(t, fact) : factText(t, locale, fact)
}
export function factText(t: Translate, locale: Locale, fact: Fact): string {
  const n = (value: number, digits?: number) => figure(locale, value, digits)
  switch (fact.code) {
    case 'reviewIssue':
      return t(`auWhat_${fact.rule}`, ruleLimits)
    case 'reviewPosition':
      return t(fact.code, { term: fact.term, position: n(fact.position) })
    case 'reviewLoss':
      return t('sgClickPeriods', {
        clicks: n(fact.clicks),
        before: n(fact.before),
        current: dayRange([fact.from, fact.to], locale)!,
        previous: dayRange([fact.previousFrom, fact.previousTo], locale)!,
      })
    case 'reviewGap':
      return t(fact.code, { term: fact.term, volume: n(fact.volume) })
    case 'reviewBroken':
      return t(fact.code, { links: fact.links, status: fact.status })
    case 'reviewSpam':
      return t(fact.code, { links: n(fact.links), domain: fact.domain })
    case 'reviewAnswer':
      return t(fact.code, { question: fact.question, passages: fact.passages })
    case 'reviewExample':
      return t(fact.code, { rival: fact.rival, examples: fact.examples })
    case 'reviewStrength':
      return t(fact.code, { own: n(fact.own), average: n(fact.average) })
  }
}
export function stepText(t: Translate, step: Step): string {
  switch (step.code) {
    case 'reviewFix':
      return t(advice(step.rule), ruleLimits)
    case 'reviewImprove':
    case 'reviewCover':
      return t(step.code, { term: step.term })
    case 'reviewReply':
      return t(step.code, { question: step.question })
    case 'reviewInspect':
      return t(step.code, { domain: step.domain })
    case 'reviewCompare':
      return t(step.code, { rival: step.rival })
    case 'reviewForward':
    case 'reviewFindLinks':
    case 'reviewRecheck':
      return t(step.code)
  }
}

// What tells two suggestions with the same action apart.
export function subjectText(t: Translate, domain: string, { statement, pages }: ReviewCard) {
  const [first, ...rest] = pages
  if (first) {
    const page = pagePath(first, domain) ?? first
    const count = statement.code === 'reviewIssue' ? statement.pages - 1 : rest.length
    return count ? t('sgMorePages', { page, count }) : page
  }
  if ('term' in statement) return statement.term
  if ('domain' in statement) return statement.domain
  if ('question' in statement) return statement.question
  return 'rival' in statement ? statement.rival : null
}
function issueTitle(t: Translate, fact: Extract<Fact, { code: 'reviewIssue' }>) {
  if (fact.rule === 'http_error' && fact.pages > 1) return t('sgBrokenTarget', { count: fact.pages - 1 })
  const rule = t(fact.rule)
  return fact.pages > 1 ? t(fact.code, { rule, pages: fact.pages }) : rule
}
export const titleText = (t: Translate, { action, statement }: ReviewCard) =>
  statement.code === 'reviewIssue' ? issueTitle(t, statement) : t(`sgTitle_${action}`)

export function archiveSubject(t: Translate, { subject, pageCount }: ReviewEntry) {
  return [
    subject?.rule ? t(subject.rule) : subject?.term,
    pageCount && t('sgPageCount', { count: pageCount }),
    subject?.path,
  ]
    .filter(Boolean)
    .join(' · ')
}

// Why something was filed away, as a name and as a sentence.
const names = {
  not_relevant: 'sgWhy_not_relevant',
  wrong_finding: 'sgWhy_wrong_finding',
  later: 'sgWhy_later',
  planned: 'sgPlanned',
  obsolete: 'acObsolete',
  declined: 'sgRejected',
  already_done: 'acAlreadyDone',
  not_now: 'acNotNow',
} as const
export const reasonName = (t: Translate, { reason }: ReviewEntry) => t(names[reason])
export function reasonText(t: Translate, locale: Locale, { reason, detail, until }: ReviewEntry) {
  if (until) return t('sgBackOn', { date: day(locale, until) })
  if (reason === 'planned') return t('sgPlannedHint')
  if (!detail) return t(`reviewArchive_${reason}`)
  return detail === 'page_changed' ||
    detail === 'new_report' ||
    detail === 'rank_changed' ||
    detail === 'source_changed'
    ? t(`sgDetail_${detail}`)
    : t(`reviewHold_${detail}`)
}
