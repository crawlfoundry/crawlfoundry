// Who reaches the tools in an organization without any website. The answer has to be the one
// of the server that admits the purchase.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { Directory } from '@crawlfoundry/contracts/organization'
import type { Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

type Access = {
  role?: 'owner' | 'admin'
  level: 'manage' | 'edit' | 'read' | 'customer'
  scope: 'all' | 'none'
  billing?: boolean
}
const both = ['backlinks', 'visibility']

async function empty() {
  const t = await setup()
  const organization = async (name: string) => {
    const id = randomUUID()
    await t.admin.query('INSERT INTO app.organization(id,name) VALUES($1,$2)', [id, name])
    await t.admin.query('INSERT INTO billing.wallet(organization_id) VALUES($1)', [id])
    return id
  }
  const join = (who: { subject: string }, team: string, access: Access) =>
    t.admin.query(
      'INSERT INTO app.membership(user_id,organization_id,role,scope,level,billing) VALUES($1,$2,$3,$4,$5,$6)',
      [who.subject, team, access.role ?? 'member', access.scope, access.level, access.billing ?? false],
    )
  const person = async (name: string) => {
    const who = { kind: 'session', subject: randomUUID(), sessionId: randomUUID(), name } as const
    await t.admin.query(
      `INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES($1,$2,$3,true,now(),now())`,
      [who.subject, name, who.subject.slice(0, 8) + '@demo.example'],
    )
    await t.admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
       VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
      [who.sessionId, randomUUID(), who.subject],
    )
    return who
  }
  const member = async (team: string, access: Access) => {
    const who = await person('Robin Keller')
    await join(who, team, access)
    return who
  }
  const view = async (who: Principal) => {
    const { rows } = await t.app.read(who, (tx) =>
      tx.execute<{ value: unknown; sites: number }>(
        sql`SELECT app.directory() AS value,(SELECT count(*)::integer FROM app.sites(NULL)) AS sites`,
      ),
    )
    const found = Directory.parse(rows[0]?.value)
    return {
      sites: rows[0]?.sites,
      tools: [...(found.tools ?? [])].sort(),
      organizations: found.organizations.map((team) => team.organizationId).sort(),
    }
  }
  const mayBuy = async (who: Principal, team: string, kind: string) => {
    const { rows } = await t.app.read(who, (tx) =>
      tx.execute<{ value: { mayBuy: boolean } }>(
        sql`SELECT jobs.check_terms(${team},${kind},'selfhost',${'a'.repeat(64)}) AS value`,
      ),
    )
    return rows[0]?.value.mayBuy
  }
  return { t, organization, join, person, member, view, mayBuy, [Symbol.asyncDispose]: () => t.close() }
}

await test('a member who may buy reaches the tools without any website', async () => {
  await using e = await empty()
  const team = await e.organization('Neue Agentur')
  for (const access of [
    { role: 'owner', level: 'manage', scope: 'all' },
    { role: 'admin', level: 'manage', scope: 'all', billing: true },
    { level: 'manage', scope: 'all' },
    { level: 'edit', scope: 'all' },
  ] satisfies Access[]) {
    const who = await e.member(team, access)
    assert.deepEqual(await e.view(who), { sites: 0, tools: both, organizations: [team] })
    assert.equal(await e.mayBuy(who, team, 'links'), true)
  }
})

await test('read rights, billing alone and customer accounts open no tool', async () => {
  await using e = await empty()
  const team = await e.organization('Neue Agentur')
  const reader = await e.member(team, { level: 'read', scope: 'all' })
  assert.deepEqual(await e.view(reader), { sites: 0, tools: [], organizations: [team] })
  assert.equal(await e.mayBuy(reader, team, 'links'), false)
  const accountant = await e.member(team, { level: 'read', scope: 'none', billing: true })
  assert.deepEqual(await e.view(accountant), { sites: 0, tools: [], organizations: [team] })
  const customer = await e.member(team, { level: 'customer', scope: 'all' })
  assert.deepEqual((await e.view(customer)).tools, [])
  await assert.rejects(e.mayBuy(customer, team, 'links'), { code: 'forbidden' })
  // An organization the directory does not list never opens a tool either.
  const hidden = await e.member(team, { level: 'edit', scope: 'none' })
  assert.deepEqual(await e.view(hidden), { sites: 0, tools: [], organizations: [] })
  // A former member without a password account has nothing left.
  const former = await e.member(team, { level: 'edit', scope: 'all' })
  await e.t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [former.subject])
  assert.deepEqual(await e.view(former), { sites: 0, tools: [], organizations: [] })
})

await test('one of two organizations is enough and no other one ever counts', async () => {
  await using e = await empty()
  const [reading, buying, foreign] = [
    await e.organization('Nur lesen'),
    await e.organization('Einkauf'),
    await e.organization('Fremd'),
  ]
  await e.member(foreign, { role: 'owner', level: 'manage', scope: 'all' })
  const who = await e.member(reading, { level: 'read', scope: 'all' })
  assert.deepEqual((await e.view(who)).tools, [])
  await e.join(who, buying, { level: 'edit', scope: 'all' })
  assert.deepEqual(await e.view(who), {
    sites: 0,
    tools: both,
    organizations: [reading, buying].sort(),
  })
  assert.equal(await e.mayBuy(who, reading, 'links'), false)
  assert.equal(await e.mayBuy(who, buying, 'links'), true)
  await assert.rejects(e.mayBuy(who, foreign, 'links'), { code: 'forbidden' })
})

await test('a module that is switched off closes its tools', async () => {
  await using e = await empty()
  const team = await e.organization('Neue Agentur')
  const who = await e.member(team, { level: 'edit', scope: 'all' })
  const off = (table: string, list: string[]) =>
    e.t.admin.query(`UPDATE ${table} SET disabled_modules=$1::text[]`, [list])
  await off('app.organization', ['visibility'])
  assert.deepEqual((await e.view(who)).tools, ['backlinks'])
  await off('app.organization', [])
  await off('app.installation', ['backlinks'])
  assert.deepEqual((await e.view(who)).tools, ['visibility'])
  await off('app.installation', [])
  // Members keep their tools when nobody may found organizations. That rule is for people without one.
  await e.t.admin.query('UPDATE app.installation SET allow_organizations=false')
  assert.deepEqual((await e.view(who)).tools, both)
})
