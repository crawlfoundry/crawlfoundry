import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { DomainStatus } from '@crawlfoundry/contracts/domain-profile'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'

const query = {
  domain: 'shop.example',
  group: 'keywords',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
}

// A blocked fetch names whom to ask (Blocked.contact), only for signed-in
// members of the organization and never with an address.
await test('a missing data provider names the operator to members and to nobody else', async () => {
  await using t = await local({ worker: false })
  const { owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  try {
    await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const person = (
      await admin.query<{ name: string; email: string }>(
        'SELECT name,email FROM auth."user" WHERE id=$1',
        [owner.subject],
      )
    ).rows[0]
    assert.ok(person)
    const status = async (profile: string) =>
      (await featureClient(t, profile)).call('domain-profile/status', query)

    // The operator sets the provider up in place and names nobody.
    const own = DomainStatus.parse(await ok(await status('owner')))
    assert.deepEqual(own.blocked, { reason: 'provider', canSetUp: true, contact: null })
    // A member of the organization reads the operator's name, never the address.
    const raw = await (await status('editor')).text()
    assert.deepEqual(DomainStatus.parse(JSON.parse(raw)).blocked, {
      reason: 'provider',
      canSetUp: false,
      contact: { name: person.name, kind: 'operator' },
    })
    assert.ok(!raw.includes(person.email))
    // A person of another organization is refused and learns no name.
    const foreign = await status('other')
    const denied = await foreign.text()
    assert.ok(foreign.status === 403 || foreign.status === 404, String(foreign.status))
    assert.ok(!denied.includes(person.name))
    assert.ok(!denied.includes(person.email))
  } finally {
    await admin.end()
  }
})
