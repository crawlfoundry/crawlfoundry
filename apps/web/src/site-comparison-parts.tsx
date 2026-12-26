import type { ReactNode } from 'react'
import { Icon } from '@crawlfoundry/ui'
import { largeHtmlBytes, ruleLevel, slowResponseMs } from '@crawlfoundry/contracts/evidence'
import {
  measureValue,
  rateMeasure,
  type ComparedMeasure,
  type ComparedPage,
  type ComparedSite,
  type Rating,
} from '@crawlfoundry/contracts/site-comparison'
import { rateVital } from '@crawlfoundry/contracts/vitals'
import { ratings, ScaleBar } from './chrome-speed-parts.tsx'
import { usePage } from './context.ts'
import type { Label, Translate } from './messages.ts'

export const measureNames = {
  response: 'pgcResponse',
  size: 'pgcSize',
  files: 'pgcFiles',
  title: 'pgcPageTitle',
  description: 'pgcDescription',
  heading: 'pgcHeading',
  structured: 'pgcStructured',
  images: 'pgcImages',
  index: 'pgcIndex',
} as const satisfies Record<ComparedMeasure, Label>
const notes = {
  response: 'pgcResponseNote',
  size: 'pgcSizeNote',
  files: 'pgcFilesNote',
  title: 'pgcTitleNote',
  description: 'pgcDescriptionNote',
  heading: 'pgcHeadingNote',
  structured: 'pgcStructuredNote',
  images: 'pgcImagesNote',
  index: 'pgcIndexNote',
} as const satisfies Record<ComparedMeasure, Label>
export function measureNote(t: Translate, measure: ComparedMeasure, locale: string) {
  const { warning: good, error: poor } = slowResponseMs
  return t(notes[measure], {
    ...{ good: good.toLocaleString(locale), poor: poor.toLocaleString(locale) },
    limit: largeHtmlBytes / 1000,
  })
}

// A value in the colour of its rating, with the word for everybody who cannot see it.
export function Rated({ rating, children }: { rating: Rating | null; children: ReactNode }) {
  const { t } = usePage()
  if (!rating) return <span>{children}</span>
  return (
    <span className={'rv-figure ' + rating}>
      {children}
      <span className="sr"> {t(ratings[rating])}</span>
    </span>
  )
}
const amount = (measure: ComparedMeasure, value: number, locale: string) => {
  const whole = (number: number) => Math.round(number).toLocaleString(locale)
  return measure === 'response'
    ? whole(value) + '\u00a0ms'
    : measure === 'size'
      ? whole(Math.max(1, value / 1000)) + '\u00a0KB'
      : whole(value)
}
const summed = new Set<ComparedMeasure>(['response', 'size', 'files'])

// What the pages of a website show together: their median, or how many of them are in order.
export function SiteValue({ site, measure }: { site: ComparedSite; measure: ComparedMeasure }) {
  const { t, locale } = usePage()
  const { value, rating } = site.measures[measure]
  if (value === null) return <span className="sub">–</span>
  return (
    <Rated rating={rating}>
      {summed.has(measure)
        ? amount(measure, value, locale)
        : t('pgcOf', { count: value, total: site.read })}
    </Rated>
  )
}
export function PageValue({ page, measure }: { page: ComparedPage; measure: ComparedMeasure }) {
  const { t, locale } = usePage()
  const value = page.facts && measureValue(page.facts, measure)
  if (!page.facts || value === null) return <span className="sub">–</span>
  const rating = rateMeasure(page.facts, measure)
  const fine = (
    <>
      <Icon name="check" />
      <span className="sr">{t('pgcFine')}</span>
    </>
  )
  const text = summed.has(measure)
    ? amount(measure, value, locale)
    : measure === 'structured'
      ? rating === 'medium'
        ? t('pgcBroken')
        : value || '–'
      : measure === 'images'
        ? value
          ? t('pgcWithout', { count: value })
          : fine
        : measure === 'index'
          ? value
            ? fine
            : t('pgcHidden')
          : value === 1
            ? fine
            : value
              ? t('pgcTimes', { count: value })
              : t('pgcMissing')
  return text === fine ? (
    <span className="rv-figure good">{fine}</span>
  ) : (
    <Rated rating={rating}>{text}</Rated>
  )
}
export function ResponseScale({ value }: { value: number | null }) {
  const { locale } = usePage()
  return (
    <ScaleBar metric="ttfb" value={value}>
      {value === null ? (
        <span className="sub">–</span>
      ) : (
        <Rated rating={rateVital('ttfb', value)}>{amount('response', value, locale)}</Rated>
      )}
    </ScaleBar>
  )
}

// Pages without a finding, with warnings and with errors as one bar.
export function CleanShare({ site }: { site: ComparedSite }) {
  const { t } = usePage()
  const { read, pages } = site
  const part = (count: number) => (100 * count) / Math.max(1, read) + '%'
  return (
    <span className="sc-clean" title={t('pgcSummary', { ...pages })}>
      <svg className="rv-shares" aria-hidden="true">
        <rect className="none" width="100%" height="7" rx="3" />
        {pages.good > 0 && <rect className="good" width={part(pages.good)} height="7" rx="3" />}
        {pages.medium > 0 && (
          <rect className="medium" x={part(pages.good)} width={part(pages.medium)} height="7" rx="3" />
        )}
        {pages.poor > 0 && (
          <rect
            className="poor"
            x={part(pages.good + pages.medium)}
            width={part(pages.poor)}
            height="7"
            rx="3"
          />
        )}
      </svg>
      <span>{t('pgcOf', { count: pages.good, total: read })}</span>
    </span>
  )
}
// Errors and warnings of one page.
export function PageFindings({ page }: { page: ComparedPage }) {
  const { t } = usePage()
  if (!page.facts) return <span className="sub">–</span>
  const errors = page.facts.rules.filter((rule) => ruleLevel(rule) === 'error').length
  const warnings = page.facts.rules.length - errors
  if (!errors && !warnings) return <span className="sub">{t('pgcNone')}</span>
  return (
    <span className="sc-counts">
      {errors > 0 && <span className="rv-figure poor">{t('pgcErrors', { count: errors })}</span>}
      {warnings > 0 && <span className="rv-figure medium">{t('pgcWarnings', { count: warnings })}</span>}
    </span>
  )
}
