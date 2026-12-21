import { createHash } from 'node:crypto'
import { z } from 'zod'
import { connectProfile } from '@crawlfoundry/core/connect-profile'

export const ConnectSelection = z.strictObject({
  id: z.uuid().toLowerCase(),
  side: z.enum(['local', 'cloud']),
  organizationId: z.uuid().toLowerCase(),
})
export const ConnectMount = ConnectSelection.extend({ binding: z.string().regex(/^[0-9a-f]{64}$/) })
type Mount = z.infer<typeof ConnectMount>

// Give the installer and the runtime the same validation, without loading
// credentials into .env, the installation record or the upgrade journal.
export function checkedConnect(
  raw: unknown,
  selection: z.infer<typeof ConnectSelection>,
  instance: { origin: string; epoch: string },
  previous?: Mount,
) {
  const config = connectProfile(raw, selection.id, instance.origin, instance.epoch)
  const organization = config.side === 'local' ? config.organizationId : config.payer
  const binding = createHash('sha256').update(JSON.stringify(config)).digest('hex')
  if (
    config.side !== selection.side ||
    organization !== selection.organizationId ||
    (previous && binding !== previous.binding)
  )
    throw new Error('Review the selected Connect profile')
  return { config, mount: ConnectMount.parse({ ...selection, binding }) }
}

const Status = z.object({
  paused: z.boolean(),
  installed: z.boolean(),
  connect: z.strictObject({
    direct: z.boolean(),
    pending: z.int().nonnegative(),
    approved: z.boolean(),
    simulation: z.boolean(),
  }),
})

// Recheck after the old services have stopped. An independent autocomplete
// change can rotate the file name without changing the paired profile.
export function requireConnectIdle(status: unknown, previous?: Mount, next?: Mount) {
  const result = Status.safeParse(status)
  if (!result.success || result.data.paused || !result.data.installed || result.data.connect.simulation)
    throw new Error('Connect requires a current, active installation')
  const { direct, pending, approved } = result.data.connect
  if (next && direct) throw new Error('Remove the saved market account before enabling Connect')
  if (pending) throw new Error('Reconcile pending Connect sales before changing providers')
  if (approved && previous?.binding !== next?.binding)
    throw new Error('Revoke the current grants before changing Connect profiles')
}
