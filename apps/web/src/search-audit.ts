import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { UrlWindow } from '@crawlfoundry/contracts/reader'

// data.url_window orders the encoded ASCII paths with COLLATE "C". Locate a
// page without putting the landing address in a request or loading page facts.
export async function findAuditPage(
  audit: AuditSummary,
  path: string,
  read: (page: string) => Promise<UrlWindow>,
) {
  let low = 1
  let high = Math.ceil(audit.pagesChecked / 20)
  let expiresAt = Infinity
  while (low <= high) {
    const page = Math.floor((low + high) / 2)
    const { run, total, rows } = await read(String(page))
    const first = rows[0]
    const last = rows.at(-1)
    if (
      run.summary.workspaceId !== audit.workspaceId ||
      run.summary.domain !== audit.domain ||
      run.summary.auditId !== audit.auditId ||
      run.summary.source !== audit.source ||
      run.summary.pagesChecked !== audit.pagesChecked ||
      total !== audit.pagesChecked ||
      rows.length !== Math.min(20, total - (page - 1) * 20) ||
      rows.some((row, i) => row.path <= (rows[i - 1]?.path ?? '')) ||
      !first ||
      !last
    )
      return 'proxy' as const
    if (run.details !== 'available' || !run.expiresAt || run.expiresAt <= Date.now())
      return 'detail_expired' as const
    expiresAt = Math.min(expiresAt, run.expiresAt)
    if (path < first.path) high = page - 1
    else if (path > last.path) low = page + 1
    else return { row: rows.find((row) => row.path === path), expiresAt }
  }
  return { row: undefined, expiresAt }
}
