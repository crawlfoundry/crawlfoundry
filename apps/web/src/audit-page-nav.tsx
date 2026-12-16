import { Button } from '@crawlfoundry/ui'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage } from './context.ts'
import { inventoryFilters, useInsights } from './audit-state.tsx'

// Previous and next page of the explorer selection the detail was opened from.
// The same server window as the list is read again, plus the neighbouring
// window only at its edge, so the order and filters stay identical.
export function PageStepper({ auditId, urlId }: { auditId: AuditId; urlId: UrlId }) {
  const { t, locale, search, site, openSite } = usePage()
  const enabled = search.ansicht === 'urls' && !search.rule && search.auditMap !== 'depth'
  const page = search.page ?? 1
  const base = { part: 'inventory' as const, ...inventoryFilters(search, false) }
  const current = useInsights(auditId, { ...base, page: String(page) }, enabled)
  const rows = current.data?.rows ?? []
  const index = rows.findIndex((row) => row.urlId === urlId)
  const total = current.data?.total ?? 0
  const before = useInsights(
    auditId,
    { ...base, page: String(Math.max(1, page - 1)) },
    enabled && index === 0 && page > 1,
  )
  const after = useInsights(
    auditId,
    { ...base, page: String(page + 1) },
    enabled && index >= 0 && index === rows.length - 1 && page * 20 < total,
  )
  if (!enabled || index < 0) return null
  const pick = (row: PageInsight | undefined, at: number) => (row ? { row, at } : undefined)
  const previous = index > 0 ? pick(rows[index - 1], page) : pick(before.data?.rows.at(-1), page - 1)
  const next =
    index < rows.length - 1 ? pick(rows[index + 1], page) : pick(after.data?.rows[0], page + 1)
  const go = (target: { row: PageInsight; at: number }) =>
    openSite(site, '/audit', {
      ...search,
      url: target.row.urlId,
      page: target.at > 1 ? target.at : undefined,
    })
  const position = t('axPosition', {
    position: ((page - 1) * 20 + index + 1).toLocaleString(locale),
    total: total.toLocaleString(locale),
  })
  // Two quiet arrows; the position is their tooltip, not a text in the head.
  return (
    <nav className="ax-stepper" aria-label={t('axStepper') + ' · ' + position}>
      <Button
        icon="left"
        className="icon-only"
        variant="ghost"
        aria-label={t('back') + ' · ' + position}
        title={t('back') + ' · ' + position}
        disabled={!previous}
        onClick={() => previous && go(previous)}
      />
      <Button
        icon="right"
        className="icon-only"
        variant="ghost"
        aria-label={t('next') + ' · ' + position}
        title={t('next') + ' · ' + position}
        disabled={!next}
        onClick={() => next && go(next)}
      />
    </nav>
  )
}
