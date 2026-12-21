import { z } from 'zod'
import { AuditImageInput, imagePreviewLimit } from '@crawlfoundry/contracts/audit-image'
import {
  ImageRequestPath,
  PublicHttpsOrigin,
  PublicHttpsBinding,
  imagePreviewBytes,
  sniffImage,
  type FetchJob,
  type FetchPage,
  type ImageType,
} from '@crawlfoundry/contracts/fetch'
import { auditInsights, auditQueries, type Database, type Principal } from '@crawlfoundry/database'
import { workspaceQuery, Fault } from './access.ts'

const Target = z.strictObject({
  origin: PublicHttpsOrigin,
  path: ImageRequestPath,
  organizationId: PublicHttpsBinding.shape.organizationId,
  workspaceId: PublicHttpsBinding.shape.workspaceId,
})

// The stored image a preview refers to. Only a public HTTPS crawl of the workspace
// website names fetchable images, and only by their recorded local path.
function storedImage(db: Database, actor: Principal, input: AuditImageInput) {
  const { workspaceId, auditId, urlId, index } = input
  return workspaceQuery(db, actor, workspaceId, Target, async (tx, s) => {
    const [run] = await auditQueries.runIndex(tx, s, auditId)
    if (!run) return undefined
    if (!run.available) throw new Fault('detail_expired')
    if (run.summary.source !== 'http' || !run.summary.publicHttps) return undefined
    const window = await auditInsights.inventory(tx, s, auditId, { part: 'page', focus: urlId })
    const asset = window?.rows[0]?.facts?.relations?.assets?.[index]
    const path = asset?.kind === 'image' ? ImageRequestPath.safeParse(asset.path).data : undefined
    const origin = PublicHttpsOrigin.safeParse('https://' + s.domain).data
    if (!path || !origin) return undefined
    return { origin, path, organizationId: s.org, workspaceId: s.site }
  })
}

// Per workspace: a request budget per minute and a few parallel previews, held in
// this process only. Exceeding either answers limit_reached.
export function imagePreviewGuard(now = Date.now) {
  const windows = new Map<string, { until: number; used: number; active: number }>()
  return (workspaceId: string) => {
    const time = now()
    for (const [key, entry] of windows) if (entry.until <= time && !entry.active) windows.delete(key)
    const entry = windows.get(workspaceId) ?? { until: time + 60_000, used: 0, active: 0 }
    if (entry.until <= time) Object.assign(entry, { until: time + 60_000, used: 0 })
    if (entry.used >= imagePreviewLimit.perMinute || entry.active >= imagePreviewLimit.parallel)
      throw new Fault('rate_limited', {
        retryAfter:
          entry.used >= imagePreviewLimit.perMinute
            ? Math.max(1, Math.ceil((entry.until - time) / 1000))
            : 1,
      })
    entry.used++
    entry.active++
    windows.set(workspaceId, entry)
    return () => {
      entry.active--
    }
  }
}

// Loads the preview of one stored image through the crawler's fetch service: SSRF
// checks, public IPv4 pinning, robots.txt, the host pool and the crawler's user agent.
// Membership and the website are checked again before every DNS query and request.
// The bytes stay in memory. Nothing is written to the database, a file or a cache.
export async function auditImagePreview(
  db: Database,
  actor: Principal,
  raw: AuditImageInput,
  fetch: FetchPage | undefined,
  admit: (workspaceId: string) => () => void,
  signal: AbortSignal,
): Promise<{ type: ImageType; bytes: Buffer }> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const input = AuditImageInput.parse(raw)
  const target = await storedImage(db, actor, input)
  if (!fetch) throw new Fault('unavailable')
  const release = admit(input.workspaceId)
  try {
    const job: FetchJob = {
      // The run keys the gateway's robots.txt cache. The approval field names the run
      // that recorded the image. The site crawl service keeps no approval of its own.
      run: input.auditId,
      origin: target.origin,
      path: target.path,
      resource: 'image',
      binding: {
        kind: 'public',
        organizationId: target.organizationId,
        workspaceId: target.workspaceId,
        approvalId: input.auditId,
      },
    }
    const authorize = () =>
      storedImage(db, actor, input).then(
        (current) => current.origin === target.origin && current.path === target.path,
        () => false,
      )
    const reply = await fetch(job, AbortSignal.any([signal, AbortSignal.timeout(15_000)]), authorize)
    if (!reply.ok)
      throw new Fault(
        reply.reason === 'oversize'
          ? 'too_large'
          : reply.reason === 'unsupported'
            ? 'invalid_request'
            : ['throttled', 'busy', 'unreachable', 'interrupted'].includes(reply.reason)
              ? 'unavailable'
              : 'not_found',
      )
    if (reply.status !== 200 || !reply.image) throw new Fault('not_found')
    const bytes = Buffer.from(reply.image.data, 'base64')
    if (bytes.byteLength > imagePreviewBytes) throw new Fault('too_large')
    // Never trust the service's label alone. The bytes must prove the same type.
    if (sniffImage(bytes) !== reply.image.type) throw new Fault('invalid_request')
    return { type: reply.image.type, bytes }
  } finally {
    release()
  }
}
