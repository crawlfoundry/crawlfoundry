import type {
  CitationExportQuery,
  CitationRow,
  CitationSource,
  VisibilityCitations,
} from '@crawlfoundry/contracts/visibility-citations'
import type { AnswerPeriod } from '@crawlfoundry/contracts/visibility-summary'
import type { Search } from './context.ts'
import type { Locale } from './messages.ts'
import { defaultStep, periodStep } from './period.ts'
import { assistantName, pointKey } from './overview-ai-data.ts'

// Measurements of today count too, unlike the visitor figures, which end with a full day. The server
// decides which day is today.
export const answerPeriod = (zeit: Search['zeit']): AnswerPeriod => ({
  days: Number(periodStep(zeit) ?? defaultStep),
})

export type Listed = Omit<CitationExportQuery, 'items'>
export function citationQuery(search: Search, period: AnswerPeriod): Listed {
  return {
    period,
    view: search.ztView ?? 'pages',
    kind: search.ztKind ?? 'cited',
    sort: search.ztSort ?? 'answers',
    descending: search.direction !== 'asc',
    text: search.ztText ?? '',
    ...(search.ztOrigin && { origin: search.ztOrigin }),
    ...(search.ztSource && { source: search.ztSource }),
    ...(search.ztOwner && { owner: search.ztOwner }),
  }
}

export const groupNames = ['own', 'rival', 'other'] as const
// Without a tracked competitor their links count as links to others, so the group stays away.
export const shownGroups = (data: Pick<VisibilityCitations, 'reason'>) =>
  groupNames.filter((group) => group !== 'rival' || !data.reason)

export const sourceTitle = (source: Pick<CitationSource, 'provider' | 'model'>) => assistantName(source)
export const percent = (part: number, whole: number, locale: Locale) =>
  whole ? (part / whole).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 }) : '–'

// The path stands first because the pages of one website differ only there.
export function addressParts({ item, domain }: Pick<CitationRow, 'item' | 'domain'>) {
  const at = item.search(/[/?]/)
  const host = at < 0 ? item : item.slice(0, at)
  const path = at < 0 ? '/' : item.slice(at)
  let shown = path
  try {
    shown = decodeURI(path)
  } catch {
    // A malformed escape stays as it is stored.
  }
  return { path: shown, host: host || domain }
}

export const coursePoints = (points: VisibilityCitations['points'], group: 'own' | 'rival' | 'other') =>
  points.map((point, i) => ({
    date: pointKey(points, i),
    value: point.answers ? (100 * point[group]) / point.answers : 0,
  }))
