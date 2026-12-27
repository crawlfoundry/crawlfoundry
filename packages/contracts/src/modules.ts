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
const Effect = z.enum(['paused', 'continues', 'partial', 'none'])
export const ModuleEffects = z.record(
  Feature,
  z.strictObject({ schedules: Effect, fetches: Effect, notifications: Effect, agents: Effect }),
)
export type ModuleEffects = z.infer<typeof ModuleEffects>
export const Modules = z.strictObject({
  workspaceId: WorkspaceId,
  effects: ModuleEffects.optional(),
  available: z.array(Feature).optional(),
  operator: z.boolean(),
  // The person may switch the modules of the organization: the owner and admins.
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

// Areas of the website overview. The list in overview_hidden.sql stays equal to it.
export const OverviewArea = z.enum([
  'monitoring',
  'googleSearch',
  'rankings',
  'audit',
  'keywords',
  'competition',
  'visibility',
  'backlinks',
])
export type OverviewArea = z.infer<typeof OverviewArea>
export const OverviewAreas = z.array(OverviewArea).max(OverviewArea.options.length)
// Names what changes instead of the whole list, so two people never undo each other.
export const ArrangeOverview = z
  .strictObject({ hide: OverviewAreas, show: OverviewAreas })
  .refine(({ hide, show }) => hide.length + show.length > 0 && !hide.some((area) => show.includes(area)))
export type ArrangeOverview = z.infer<typeof ArrangeOverview>
export const ArrangedOverview = z.strictObject({ workspaceId: WorkspaceId, hidden: OverviewAreas })
export type ArrangedOverview = z.infer<typeof ArrangedOverview>

const Selection = z
  .array(Feature)
  .max(Feature.options.length)
  .refine((items) => new Set(items).size === items.length)
export const ModuleDefaults = z.strictObject({
  version: Revision.max(2147483647),
  enabled: Selection,
  available: Selection,
})
export const SetModuleDefaults = ModuleDefaults.omit({ available: true }).extend({
  applyExisting: z.boolean().optional(),
})
export type SetModuleDefaults = z.infer<typeof SetModuleDefaults>
