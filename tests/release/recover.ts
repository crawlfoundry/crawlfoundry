import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

type Controller = (
  dir: string,
  action: string,
  args?: string[],
  options?: { status?: number; input?: string },
) => string

type Recovery = {
  source: string
  restored: string
  old: { id: string; epoch: string }
  origin: string
  archive: string
  key: string
  version: string
  schema: number
  fingerprint?: string
  email: string
  organization: string
  password: string
  receipts: string[]
}

// Use the controller matching the archive for the entire handoff. Keep the
// stopped source until its roles and erasures have been reconciled.
export function recover(cli: Controller, input: Recovery, removeContainers: () => void) {
  const { source, restored, old, origin, archive, key, email, organization, password } = input
  const restore = [
    '--origin',
    origin,
    '--mode',
    'nginx',
    '--upstream',
    '3411',
    '--archive',
    archive,
    '--key',
    key,
    '--offline',
  ]
  cli(restored, 'restore', restore, { status: 1 })
  assert.ok(!existsSync(restored))
  cli(source, 'stop')
  const response = cli(restored, 'restore', restore)
  const proof = z
    .object({
      source: z.literal(old.id),
      sourceVersion: z.literal(input.version),
      sourceSchema: z.literal(input.schema),
      assets: z.int().positive(),
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      db: z.object({
        paused: z.literal(true),
        installed: z.literal(false),
        schema: z.literal(input.schema),
      }),
    })
    .parse(JSON.parse(response.split('\n')[0]!))
  if (input.fingerprint) assert.equal(proof.fingerprint, input.fingerprint)
  const target = z
    .object({
      id: z.string(),
      epoch: z.uuid(),
      version: z.literal(input.version),
    })
    .parse(JSON.parse(readFileSync(join(restored, 'instance.json'), 'utf8')))
  assert.notEqual(target.epoch, old.epoch)
  assert.notEqual(target.id, old.id)
  cli(restored, 'start', [], { status: 1 })
  cli(restored, 'stop')
  const owners = z
    .object({ organizations: z.array(z.object({ id: z.uuid() })) })
    .parse(JSON.parse(cli(restored, 'candidates', ['--email', email])))
  assert.equal(owners.organizations[0]?.id, organization)
  const resume = ['--from', source, '--email', email, '--organization', organization]
  cli(restored, 'resume', resume, { input: password, status: 1 })
  removeContainers()
  cli(
    restored,
    'resume',
    ['--source-lost', '--email', email, '--organization', organization, '--reconciled'],
    { status: 1, input: password },
  )
  const receipts = input.receipts.flatMap((id) => ['--receipt', id])
  cli(restored, 'resume', [...resume, '--reconciled', ...receipts], { input: password })
  assert.equal(readFileSync(join(source, 'retired'), 'utf8'), target.id)
  cli(restored, 'stop')
  // Recreate a stop after approval committed and before the marker was persisted.
  unlinkSync(join(restored, 'approved'))
  cli(restored, 'resume', [...resume, '--reconciled'], {
    status: 1,
    input: randomBytes(24).toString('hex'),
  })
  cli(restored, 'start')
  cli(restored, 'resume', [...resume, '--reconciled'], { status: 1, input: password })
  cli(source, 'start', [], { status: 1 })
}
