import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { HeaderTabs } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

export const auditSections = [
  'findings',
  'urls',
  'statistik',
  'leistung',
  'daten',
  'links',
  'index',
  'vergleich',
  'history',
] as const
export type AuditSection = (typeof auditSections)[number] | 'summary'

// The tabs of the Site Audit. Its schedule keeps them without choosing one.
export function useAuditTabs<S extends AuditSection | 'automation'>(
  selected: S,
  result: AuditSummary | null | undefined,
  change: (id: AuditSection) => void,
): HeaderTabs<AuditSection | S> {
  const { site, t, locale } = usePage()
  const count = (value: number | undefined) =>
    value === undefined ? {} : { count: value.toLocaleString(locale) }
  return {
    label: t('audit'),
    selected,
    items: [
      { id: 'summary', label: t('overview') },
      { id: 'findings', label: t('findings'), ...count(result?.findingCount) },
      { id: 'urls', label: t('auditPages'), ...count(result?.pagesChecked) },
      { id: 'statistik', label: t('asTabStatistics') },
      { id: 'leistung', label: t('auPerformance') },
      { id: 'daten', label: t('auStructured') },
      { id: 'links', label: t('auLinks') },
      ...(inspects(site) ? [{ id: 'index' as const, label: t('giTitle') }] : []),
      { id: 'vergleich', label: t('asTabCompare') },
      { id: 'history', label: t('auCrawls') },
    ],
    change: (id) => id !== 'automation' && change(id),
  }
}

// Whether Google answers questions about single pages of this website.
export const inspects = (site: ReturnType<typeof usePage>['site']) =>
  !!site.modules?.includes('googleSearch') && site.indicators?.search?.management?.permitted === true
