// A new access for a connected analytics service keeps the source, and with it every number of
// the past. Only who manages this very website may set one.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { digest } from '@crawlfoundry/core'
import { sources, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'

type Provider = NonNullable<SourceState['source']>['provider']
const [initial, renewed] = ['a'.repeat(100), 'b'.repeat(100)] as const

await test('a new access keeps the source of a website and everything it has measured', async () => {
  await using t = await setup()
  const { app: db, admin } = t
  const { owner, reader, other, a, c } = t.fixture
  const id = randomUUID()
  type Attempt = { actor?: Principal; site?: WorkspaceId; provider?: Provider; sealed?: string | null }
  const attach = (
    replace: string | undefined,
    { actor = owner, site = a, provider = 'umami', sealed = renewed }: Attempt = {},
  ) =>
    moduleCommand('monitoring', db, actor, site, (tx, scope) =>
      sources.attach(tx, scope, 'monitoring', {
        ...{ id, provider, target: 'https://zahlen.example#1', label: 'garten.example', sealed },
        fingerprint: digest(randomUUID()),
        ...(replace && { replace }),
      }),
    )
  assert.equal(await attach(undefined, { sealed: initial }), id)
  await admin.query(
    `UPDATE data.measurement_source
     SET fetched_at=1000,attempted_at=2000,failure='access',snapshot='{"kind":"traffic"}' WHERE id=$1`,
    [id],
  )
  const stored = async () =>
    (
      await admin.query<Record<string, unknown>>(
        `SELECT id,provider,target,sealed,failure,snapshot,fetched_at,attempted_at,created_at
         FROM data.measurement_source`,
      )
    ).rows
  const before = await stored()
  assert.equal(before.length, 1)

  // A reader, somebody of another organization and a source of another website change nothing.
  await assert.rejects(attach(id, { actor: reader }))
  await assert.rejects(attach(id, { actor: other }))
  assert.equal(await attach(id, { actor: other, site: c }).catch(() => null), null)
  // Neither another service nor an access that is missing takes its place.
  assert.equal(await attach(id, { provider: 'matomo' }), null)
  assert.equal(await attach(id, { provider: 'gsc' }), null)
  await assert.rejects(attach(id, { sealed: null }))
  assert.deepEqual(await stored(), before)

  assert.equal(await attach(id), id)
  assert.deepEqual(await stored(), [
    { ...before[0], sealed: renewed, failure: null, attempted_at: null },
  ])
})
