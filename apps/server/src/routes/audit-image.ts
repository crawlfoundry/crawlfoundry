import { Hono } from 'hono'
import { AuditImageInput, imagePreviewMaxAge } from '@crawlfoundry/contracts/audit-image'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { Fault } from '@crawlfoundry/core'
import { auditImagePreview, imagePreviewGuard } from '@crawlfoundry/core/audit-image'
import type { Services } from '../services.ts'
import { input, respondImage } from '../transport.ts'

// Image previews for the page detail of a site audit. The app's CSP keeps
// img-src 'self', so the server hands the image over instead of a foreign address.
// The request names a stored image of a run (audit, page, position), never a URL.
// Signed-in sessions only, from this origin only. The fetch runs through the crawler's
// fetch service without the user's cookies or headers.
// Owner rule: foreign images are never stored. The bytes pass through memory only, with
// no database row, file, object store or server cache. Only the user's browser may keep
// a preview briefly (Cache-Control: private).
export function auditImageRoutes({ db, actor }: Services, fetch?: FetchPage) {
  const admit = imagePreviewGuard()
  return new Hono().get(
    '/api/v1/workspaces/:workspaceId/audits/:auditId/urls/:urlId/images/:index',
    async (c) => {
      const site = c.req.header('Sec-Fetch-Site')
      if (c.req.header('authorization') || (site !== undefined && site !== 'same-origin'))
        throw new Fault('forbidden')
      const target = input(AuditImageInput, c.req.param())
      const { type, bytes } = await auditImagePreview(
        db,
        await actor(c.req.raw),
        target,
        fetch,
        admit,
        c.req.raw.signal,
      )
      return respondImage(c, type, bytes, imagePreviewMaxAge)
    },
  )
}
