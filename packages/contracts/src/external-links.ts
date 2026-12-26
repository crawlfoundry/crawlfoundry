import { z } from 'zod'

// Every external address of a run, stored once with the answer of the status check and the
// pages that link to it. Origin and path only, never a query. A link in the navigation of
// five thousand pages takes one range instead of five thousand rows.
export const ExternalState = z.enum(['broken', 'redirect', 'unverified', 'ok', 'unchecked'])
export type ExternalState = z.infer<typeof ExternalState>
// Bounds as data.store_external.
export const externalTargetLimit = 20_000
export const externalRangeLimit = 200_000
const ordinal = z.int().min(0).max(100_000)
export const ExternalTargets = z
  .array(
    z.tuple([
      z.string().min(10).max(400),
      // Position in ExternalState. `unchecked`: beyond the addresses a run asks for.
      z.int().min(0).max(4),
      z.int().min(100).max(599).nullable(),
      // Number of linking pages, then their positions in the report as pairs of first and last.
      z.int().min(1).max(100_000),
      z.array(ordinal).max(2 * externalRangeLimit),
    ]),
  )
  .max(externalTargetLimit)
export type ExternalTargets = z.infer<typeof ExternalTargets>
