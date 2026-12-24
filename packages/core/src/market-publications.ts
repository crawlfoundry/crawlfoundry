export { validateMarketPlan, unavailable as unavailableMarket } from './market-plan.ts'
import { z } from 'zod'
import type { Scope } from '@crawlfoundry/database'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, DomainSnapshot, MarketLinks, SnapshotInfo } from '@crawlfoundry/contracts/documents'
import type { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  DomainReportDocument,
  AnyLinkReportDocument,
  MarketReportDelivery,
  TargetLinkReportDocument,
  TargetReportDocument,
} from '@crawlfoundry/contracts/market-reports'
import { MarketGateway, gatewayReader } from './providers/market-gateway.ts'
import type { Transport } from './providers/provider-http.ts'
import { digest } from './digest.ts'

export const libraryBytes = 32 * 1024 * 1024
// This catalogue can only distribute already acquired, permanently storable
// material. A gateway needs a separate opt-in and has no billing authority.
const publication = z
  .strictObject({
    grantId: z.uuid(),
    organizationId: OrganizationId,
    workspaceId: WorkspaceId,
    customerId: z.uuid(),
    keepCopy: z.literal(true),
    expiresAt: z.int().positive(),
    gateway: MarketGateway.optional(),
    bodies: z
      .array(z.discriminatedUnion('kind', [DomainSnapshot, MarketLinks]))
      .min(1)
      .max(500)
      .optional(),
  })
  .refine((value) => !!value.bodies || !!value.gateway)
type RecordBody = DomainSnapshot | MarketLinks
type ReportBody =
  DomainReportDocument | AnyLinkReportDocument | TargetReportDocument | TargetLinkReportDocument
type Purchased = RecordBody | ReportBody
type Publication = z.infer<typeof publication>
const metadata = z.object(SnapshotInfo.shape)
export type Entry = {
  grant: Omit<Publication, 'bodies' | 'gateway'>
  id: DocumentId
  token: string
  body: RecordBody
  info: SnapshotInfo
  count: number
}
export type MarketLibrary = ReturnType<typeof createMarketLibrary>

function identifier(token: string) {
  const key = digest('market-library/v1/' + token)
  return DocumentId.parse(
    [
      key.slice(0, 8),
      key.slice(8, 12),
      '8' + key.slice(13, 16),
      '8' + key.slice(17, 20),
      key.slice(20, 32),
    ].join('-'),
  )
}

type Site = Pick<Scope, 'org' | 'site' | 'customer'>
function entitled(s: Site, g: Entry['grant']) {
  return (
    g.organizationId === s.org &&
    g.workspaceId === s.site &&
    g.customerId === s.customer &&
    g.expiresAt > Date.now()
  )
}

// A purchased module becomes its own document kind. It is never a library entry.
function reportEntry(grant: Entry['grant'], raw: MarketReportDelivery) {
  const parsed = MarketReportDelivery.parse(raw)
  const body: ReportBody = {
    domainReport: DomainReportDocument,
    linkReport: AnyLinkReportDocument,
    targetReport: TargetReportDocument,
    targetLinkReport: TargetLinkReportDocument,
  }[parsed.kind].parse({ ...parsed, delivery: 'purchase' })
  const serialized = JSON.stringify(body)
  const size = Buffer.byteLength(serialized)
  if (size > 2 * 1024 * 1024) throw new Error('Market report limit exceeded')
  const token = digest(JSON.stringify(['market-library/v1', scope(grant), digest(serialized)]))
  return { item: { grant, id: identifier(token), token, body, count: body.report.rows.length }, size }
}

function scope(grant: Entry['grant']) {
  return [grant.grantId, grant.organizationId, grant.workspaceId, grant.customerId]
}

export function marketEntry(
  grant: Entry['grant'],
  raw: RecordBody,
  delivery?: 'library' | 'purchase',
): { item: Entry; size: number }
export function marketEntry(
  grant: Entry['grant'],
  raw: RecordBody | MarketReportDelivery,
  delivery: 'purchase',
): { item: Pick<Entry, 'grant' | 'id' | 'token' | 'count'> & { body: Purchased }; size: number }
export function marketEntry(
  grant: Entry['grant'],
  raw: RecordBody | MarketReportDelivery,
  delivery: 'library' | 'purchase' = 'library',
) {
  if ('report' in raw) {
    if (delivery !== 'purchase' || 'delivery' in raw) throw new Error('Unsupported market delivery')
    return reportEntry(grant, raw)
  }
  if (raw.delivery !== undefined || (raw.globalLinks && delivery !== 'purchase'))
    throw new Error('Unsupported market delivery')
  const body: RecordBody = { ...raw, delivery }
  const info = metadata.parse(body)
  const serialized = JSON.stringify(body)
  const size = Buffer.byteLength(serialized)
  if (size > 2 * 1024 * 1024) throw new Error('Market snapshot limit exceeded')
  const token = digest(JSON.stringify(['market-library/v1', scope(grant), digest(serialized)]))
  const item: Entry = {
    grant,
    id: identifier(token),
    token,
    body,
    info,
    count: body.kind === 'marketLinks' ? body.links.length : body.rows.length,
  }
  return { item, size }
}

export function createMarketLibrary(input: unknown, options?: { external: boolean; send?: Transport }) {
  const publications = z.array(publication).min(1).max(500).parse(input)
  const indexed = new Map<string, Entry>()
  const seen = new Set<string>()
  let bytes = 0
  const sources = new Map<string, { grant: Entry['grant']; gateway: MarketGateway }>()
  const prepare = gatewayReader(options?.send)
  for (const { bodies = [], gateway, ...grant } of publications) {
    const { organizationId, workspaceId, customerId } = grant
    if (gateway) {
      if (!options?.external) throw new Error('External market access disabled')
      for (const kind of gateway.kinds) {
        const key = workspaceId + '/' + kind
        if (sources.has(key)) throw new Error('Ambiguous market source')
        sources.set(key, { grant, gateway })
      }
    }
    for (const raw of bodies) {
      const { item, size } = marketEntry(grant, { ...raw, domain: marketDomain(raw.domain) })
      bytes += size
      if (bytes > libraryBytes) throw new Error('Market library limit exceeded')
      const { body, info, token } = item
      const identity = JSON.stringify([
        organizationId,
        workspaceId,
        customerId,
        body.kind,
        info.domain,
        info.date,
        info.market,
        info.source,
        info.sourceVersion,
        info.depth,
        info.origin,
      ])
      if (seen.has(identity) || indexed.size >= 500) throw new Error('Ambiguous market publication')
      seen.add(identity)
      indexed.set(token, item)
    }
  }
  const entries = [...indexed.values()].sort(
    (a, b) => b.info.date.localeCompare(a.info.date) || a.token.localeCompare(b.token),
  )
  function lookup(s: Site, kind: RecordBody['kind']) {
    const now = Date.now(),
      today = new Date(now).toISOString().slice(0, 10)
    return entries.filter(
      ({ grant: g, body: b }) => b.kind === kind && entitled(s, g) && b.date <= today,
    )
  }
  function gateway(s: Site, selection: MarketSelection) {
    const source = sources.get(s.site + '/' + selection.kind)
    if (!source || !entitled(s, source.grant)) return
    const { grant, gateway } = source
    return { grant, ...prepare(gateway, grant, selection) }
  }
  return Object.assign(lookup, { gateway })
}
