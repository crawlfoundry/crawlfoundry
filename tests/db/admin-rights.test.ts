import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeModule, getModules, registerSite } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

// The route test covers who is refused. This one covers what an admin really changes.
await test('admins register websites and switch the modules of their organization only', async () => {
  await using t = await setup()
  const { a, org, owner, editor } = t.fixture
  const answer = (work: Promise<unknown>) =>
    work.then(
      () => 'ok',
      (error: { code?: string }) => error.code,
    )
  const member = (role: string, level: string) =>
    t.admin.query('UPDATE app.membership SET role=$1,level=$2 WHERE user_id=$3 AND organization_id=$4', [
      role,
      level,
      editor.subject,
      org,
    ])
  const register = (who: Principal, domain: string) =>
    answer(registerSite(t.app, who, a, { domain, organizationId: org, confirmed: true }))
  const toggle = async (who: Principal, level: 'organization' | 'installation') => {
    const { organizationVersion, installationVersion } = await getModules(t.app, who, a)
    const version = level === 'organization' ? organizationVersion : installationVersion
    return answer(changeModule(t.app, who, a, { feature: 'keywords', level, enabled: false, version }))
  }

  await member('admin', 'manage')
  assert.equal((await getModules(t.app, editor, a)).owner, true)
  assert.equal(await register(editor, 'admin.example'), 'ok')
  assert.equal(await toggle(editor, 'organization'), 'ok')
  assert.ok(!(await getModules(t.app, owner, a)).organization.includes('keywords'))
  // The whole installation stays with its operator.
  assert.equal(await toggle(editor, 'installation'), 'forbidden')

  await member('member', 'manage')
  assert.equal((await getModules(t.app, editor, a)).owner, false)
  assert.equal(await register(editor, 'manager.example'), 'forbidden')
  assert.equal(await toggle(editor, 'organization'), 'forbidden')
  const sites = await t.admin.query("SELECT domain FROM app.workspace WHERE domain LIKE '%.example'")
  const domains = sites.rows.map((row: { domain: string }) => row.domain)
  assert.ok(domains.includes('admin.example') && !domains.includes('manager.example'))
})
