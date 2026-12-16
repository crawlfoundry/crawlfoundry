import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { LinkInsight } from '@crawlfoundry/contracts/audit-insights'
import { RequestError } from './api.ts'
import { useObservedPages } from './content-source.tsx'
import { displayDate, usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { auditIdeas } from './keyword-research-audit.ts'

export type Observed = ReturnType<typeof useAuditIdeas>

export function useAuditIdeas(summary: AuditSummary) {
  const { site, client, search, t, locale } = usePage()
  const { auditId } = summary
  const { pages, status } = useObservedPages(summary)
  const url =
    search.report === auditId ? pages?.find((page) => page.urlId === search.url)?.urlId : undefined
  const valid = !!pages && ((!search.url && !search.report) || !!url)
  const links = useSiteQuery(
    ['research-anchors', auditId, url],
    async (signal) => {
      const rows: LinkInsight[] = []
      let total = Infinity
      let expiresAt = Infinity
      // Bound the initial read even on sites with thousands of internal links.
      for (let n = 1; n <= 5 && rows.length < total; n++) {
        const part = await client.insights(
          auditId,
          {
            part: 'links',
            page: String(n),
            ...(url && { focus: url, side: 'in' }),
          },
          signal,
        )
        if (
          part.workspaceId !== site.workspaceId ||
          part.auditId !== auditId ||
          part.part !== 'links' ||
          part.focus?.urlId !== url ||
          (n > 1 && part.total !== total) ||
          part.rows.length !== Math.min(20, part.total - rows.length)
        )
          throw new RequestError('not_found')
        expiresAt = Math.min(expiresAt, part.expiresAt)
        total = part.total
        rows.push(...part.rows)
      }
      return { rows, total, expiresAt }
    },
    valid,
  )
  const expired = useExpired(links.data?.expiresAt ?? Infinity)
  const anchors = valid && !links.isError && !expired ? links.data : undefined
  return {
    rows: valid && pages ? auditIdeas(pages, anchors?.rows ?? [], url) : [],
    pending: valid && links.isPending,
    status:
      status ?? (valid && links.isError ? <ResultPanel query={links}>{() => null}</ResultPanel> : null),
    note: (
      <span className="sub">
        {t('krAudited', { date: displayDate(summary.checkedAt, locale) })}
        {summary.coverage === 'partial' && ' · ' + t('partial')}
        {anchors &&
          anchors.rows.length < anchors.total &&
          ' · ' + t('krAuditLimit', { count: anchors.rows.length, total: anchors.total })}
        {' · '}
        {t('krAuditHint')}
      </span>
    ),
  }
}
