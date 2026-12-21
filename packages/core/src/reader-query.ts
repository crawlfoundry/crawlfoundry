import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { MarketKind } from '@crawlfoundry/contracts/reader'
import type { MeasurementFeature } from '@crawlfoundry/contracts/settings'
import {
  marketReader,
  measurementReader,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceQuery } from './access.ts'

// SQL checks the permission before projecting any rows. Verify it again
// outside the repeatable-read snapshot before returning a delayed response.
export async function readerQuery<S extends z.ZodType>(
  db: Database,
  actor: Principal,
  input: { workspaceId: WorkspaceId } & (
    { kind: MarketKind; ids: (value: z.output<S>) => string[] } | { feature: MeasurementFeature }
  ),
  schema: S,
  load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
) {
  const { workspaceId } = input
  let stamp = ''
  let revision = -1
  const result = await workspaceQuery(db, actor, workspaceId, schema, async (tx, s) => {
    stamp = s.stamp
    revision = s.revision
    return load(tx, s)
  })
  await workspaceQuery(db, actor, workspaceId, z.literal(true), async (tx, s) => {
    const permitted =
      'kind' in input
        ? await marketReader.allowed(tx, s, input.kind, input.ids(result))
        : (await measurementReader.features(tx, s)).includes(input.feature)
    if (s.stamp !== stamp || !permitted) throw new Fault('forbidden')
    if (s.revision !== revision) throw new Fault('conflict')
    return true as const
  })
  return result
}
