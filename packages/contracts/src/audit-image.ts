import { z } from 'zod'
import { AuditId, UrlId, WorkspaceId } from './access.ts'

// A preview names one image of one stored page of one run by its position in the
// stored asset list. It never carries an address, so only files the crawl recorded
// for this workspace can be requested.
export const AuditImageInput = z.strictObject({
  workspaceId: WorkspaceId,
  auditId: AuditId,
  urlId: UrlId,
  // Up to 50 assets per kind and three kinds per page (page-relations.ts).
  index: z.coerce.number().int().min(0).max(149),
})
export type AuditImageInput = z.infer<typeof AuditImageInput>

// Previews per workspace and minute, and parallel previews per workspace.
export const imagePreviewLimit = { perMinute: 120, parallel: 4 } as const
// The browser may keep a preview for this long. The server keeps nothing.
export const imagePreviewMaxAge = 600

export function auditImagePath(input: AuditImageInput) {
  const { workspaceId, auditId, urlId, index } = AuditImageInput.parse(input)
  return `/api/v1/workspaces/${workspaceId}/audits/${auditId}/urls/${urlId}/images/${index}`
}
