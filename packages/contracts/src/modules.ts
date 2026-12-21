import { z } from 'zod'
import { WorkspaceId, Revision } from './access.ts'

// Optional capabilities that have both an interactive surface and a server gate.
export const Feature = z.enum([
  'keywords',
  'monitoring',
  'googleSearch',
  'competition',
  'backlinks',
  'visibility',
  'knowledge',
  'reports',
  'content',
  'agents',
])
export type Feature = z.infer<typeof Feature>
export const Modules = z.strictObject({
  workspaceId: WorkspaceId,
  available: z.array(Feature).optional(),
  operator: z.boolean(),
  owner: z.boolean(),
  installation: z.array(Feature),
  organization: z.array(Feature),
  installationVersion: Revision,
  organizationVersion: Revision,
})
export type Modules = z.infer<typeof Modules>
export const Toggle = z.strictObject({
  feature: Feature,
  level: z.enum(['installation', 'organization']),
  enabled: z.boolean(),
  version: Revision,
})
export type Toggle = z.infer<typeof Toggle>
