import { z } from 'zod'
import { WorkspaceId, OrganizationId, Site } from './access.ts'
import { GoogleAccount, Forget } from './google.ts'
import { Provider, SourceFeature, SourceId, Disconnect } from './sources.ts'
import { shortText } from './documents.ts'

export const Connections = z.strictObject({
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  sites: z
    .array(
      z.strictObject({
        id: SourceId,
        provider: Provider,
        feature: SourceFeature,
        label: shortText(500),
      }),
    )
    .max(2),
  gsc: z.array(GoogleAccount).max(100),
  ga4: z.array(GoogleAccount).max(100),
})
export type Connections = z.infer<typeof Connections>
export const RemoveConnection = z.discriminatedUnion('kind', [
  Disconnect.extend({ kind: z.literal('website') }),
  Forget.extend({ kind: z.literal('account') }),
])
export type RemoveConnection = z.infer<typeof RemoveConnection>

const Service = z.enum(['gsc', 'analytics', 'bing', 'github', 'indexNow', 'programs'])
export type Service = z.infer<typeof Service>
export const ConnectionSearch = z.strictObject({
  search: z
    .string()
    .trim()
    .max(100)
    .regex(/^[^\p{Cc}]*$/u)
    .optional(),
  page: z.int().min(1).max(1000000).optional(),
  size: z.int().min(1).max(500).optional(),
  // attention: something no longer delivers. missing: search or visitors do not deliver yet.
  // With a service both words mean this one only.
  filter: z.enum(['attention', 'missing']).optional(),
  service: Service.optional(),
  sort: z.enum(['domain', 'customer', ...Service.options]).optional(),
  descending: z.boolean().optional(),
})
export type ConnectionSearch = z.infer<typeof ConnectionSearch>
const Status = z.strictObject({
  // off: the module of this service is switched off.
  state: z.enum(['connected', 'disconnected', 'attention', 'pending', 'off']),
  connected: z.boolean(),
  lastSuccessAt: z.int().positive().nullable(),
  // access: only a new sign-in or permission helps.
  reason: z.enum(['disconnected', 'no_success', 'access', 'unavailable']).nullable(),
})
const amount = z.int().nonnegative()
export const ConnectionOverview = z.strictObject({
  // The websites of this search and filter. `found` counts every filter of the same search.
  total: amount,
  found: z.strictObject({ all: amount, attention: amount, missing: amount }),
  // Websites on which a service works, waits for its first data or needs attention.
  counts: z.record(Service, amount),
  waiting: z.record(Service, amount),
  troubled: z.record(Service, amount),
  // Where the visitors come from: the working and the troubled websites of each provider.
  providers: z.partialRecord(Provider, z.strictObject({ connected: amount, attention: amount })),
  items: z.array(
    z.strictObject({
      workspaceId: WorkspaceId,
      domain: Site.shape.domain,
      name: z.string().nullable(),
      customer: z.string().nullable(),
      provider: Provider.nullable(),
      programCount: amount,
      services: z.record(Service, Status),
    }),
  ),
})
export type ConnectionOverview = z.infer<typeof ConnectionOverview>
export type SiteConnections = ConnectionOverview['items'][number]
