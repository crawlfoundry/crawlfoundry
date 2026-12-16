import { z } from 'zod'
import { WorkspaceId, OrganizationId } from './access.ts'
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
