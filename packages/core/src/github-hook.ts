import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { providerSettings as store, type Database } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { providerKey } from './provider-profile.ts'
import { openSealed, seal } from './sources.ts'

const context = Buffer.from('crawl-foundry/github-webhook/v1')
export const sealHook = (key: Buffer, secret: string) => seal(providerKey(key), secret, context)

const id = z.int().positive()
// GitHub sends the time as text or in seconds.
const moment = z.union([z.iso.datetime({ offset: true }), z.int().positive()])
const event = z.object({
  action: z.string(),
  installation: z.object({ id, updated_at: moment.nullish() }),
  repositories_removed: z.array(z.object({ id })).max(5000).optional(),
})

export function signedGithubEvent(secret: string, headers: Headers, raw: Uint8Array) {
  if (raw.byteLength > 65_536) throw new Fault('too_large')
  const signature = headers.get('x-hub-signature-256') ?? ''
  const expected = createHmac('sha256', secret).update(raw).digest()
  if (
    !/^sha256=[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))
  )
    throw new Fault('forbidden')
  const delivery = z.uuid().safeParse(headers.get('x-github-delivery'))
  if (!delivery.success) throw new Fault('invalid_request')
  const kind = headers.get('x-github-event')
  if (kind !== 'installation' && kind !== 'installation_repositories') return null
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new Fault('invalid_request')
  }
  const parsed = event.safeParse(body)
  if (!parsed.success) throw new Fault('invalid_request')
  const { action, installation, repositories_removed: removed } = parsed.data
  if (kind === 'installation_repositories') {
    if (action !== 'removed') return null
    if (!removed?.length) throw new Fault('invalid_request')
  } else if (!['deleted', 'suspend', 'unsuspend'].includes(action)) return null
  const changed = installation.updated_at
  // A removed installation never returns with its number, so its message is never too late.
  let reported = kind === 'installation' && action === 'deleted' ? Date.now() : null
  if (changed) reported ??= typeof changed === 'number' ? changed * 1000 : Date.parse(changed)
  if (reported === null && !['1', '7'].includes(delivery.data[14]!)) throw new Fault('invalid_request')
  return {
    installation: installation.id,
    delivery: delivery.data,
    hash: createHash('sha256').update(raw).digest('hex'),
    repositories: kind === 'installation' ? null : removed!.map(({ id }) => id),
    reported,
  }
}

export async function receiveGithubHook(db: Database, key: Buffer, headers: Headers, raw: Uint8Array) {
  const setting = await store.githubHookKey(db)
  if (!setting) throw new Fault('forbidden')
  const secret = z.string().parse(openSealed(providerKey(key), setting.sealed, context))
  const row = signedGithubEvent(secret, headers, raw)
  if (row)
    await store.revokeGithub(
      db,
      setting.grant,
      row.installation,
      row.delivery,
      row.hash,
      row.repositories,
      row.reported,
    )
  return { received: true as const }
}
