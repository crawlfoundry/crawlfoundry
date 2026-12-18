import type { PagerText } from '@crawlfoundry/ui'
import type { Translate } from './messages.ts'

// Pager labels of the keyword detail cards.
export function detailPagerText(t: Translate, locale: string): PagerText {
  const n = (value: number) => value.toLocaleString(locale)
  return {
    label: t('klPages'),
    range: (from, to, all) => t('klRange', { from: n(from), to: n(to), total: n(all) }),
    perPage: t('klPerPage'),
    previous: t('pagerPrevious'),
    next: t('pagerNext'),
    page: (number) => t('klPageNumber', { page: number }),
    format: n,
  }
}
