import type { PagerText } from '@crawlfoundry/ui'
import type { Locale, Translate } from './messages.ts'

// The pager texts of the overview's tables.
export function pagerText(t: Translate, locale: Locale): PagerText {
  const n = (value: number) => value.toLocaleString(locale)
  return {
    label: t('mvPages'),
    range: (from, to, total) => t('mvRange', { from: n(from), to: n(to), total: n(total) }),
    perPage: t('mvPerPage'),
    previous: t('pagerPrevious'),
    next: t('pagerNext'),
    page: (page) => t('mvPage', { page: n(page) }),
    format: n,
  }
}
