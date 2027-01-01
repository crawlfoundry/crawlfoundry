// Several GitHub accounts on an installation that already has connections
// (0091_repository_accounts.sql, github_accounts.sql). They keep working, each
// only in its own organization.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { bind, listScopes, openDatabase, type Principal } from '@crawlfoundry/database'
import { change, githubAccounts } from '@crawlfoundry/database/repository'
import { files } from '../../packages/database/src/history.ts'
import { beforeMigration } from './before-migration.ts'

await test('existing connections become confirmed projects of their own organization', async () => {
  await using resources = new AsyncDisposableStack()
  // The number belongs to whoever registers the migration.
  const migration = files.find((name) => /^\d{4}_repository_accounts\.sql$/.test(name))
  assert.ok(migration)
  const { db, f, epoch, urls, upgrade } = await beforeMigration(resources, migration)
  for (const [installation, team] of [
    [23, f.org],
    [31, f.foreignOrg],
    // Its last website disconnected before the upgrade.
    [47, f.org],
  ])
    await db.query(
      'INSERT INTO app.repository_installation(installation_id,organization_id) VALUES($1,$2)',
      [installation, team],
    )
  for (const row of [
    [f.a, f.org, 23, 45, 'studio', 'site', 'merge', true, 3],
    [f.b, f.org, 47, 46, 'former', 'old', 'pull_request', false, 2],
    [f.c, f.foreignOrg, 31, 61, 'client', 'website', 'pull_request', true, 1],
  ])
    await db.query(
      `INSERT INTO app.repository_connection(workspace_id,organization_id,installation_id,repository_id,
         owner,repo,base_branch,root,access,enabled,revision) VALUES($1,$2,$3,$4,$5,$6,'main','',$7,$8,$9)`,
      row,
    )
  await db.query('COMMIT')
  const connections = async () => {
    const { rows } = await db.query<Record<string, unknown>>(
      'SELECT * FROM app.repository_connection ORDER BY repository_id',
    )
    return rows
  }
  const before = await connections()
  await upgrade('all')
  assert.deepEqual(
    await connections(),
    before.map((row) => ({ ...row, project_hint: null, bound_at: null })),
  )

  const app = await openDatabase({
    url: urls.app,
    role: 'app',
    epoch,
    policy,
    onError: (error: Error) => assert.fail(error),
  })
  resources.defer(() => app.close())
  const view = (who: Principal, team: string) => app.read(who, (tx) => githubAccounts(tx, team))
  const own = await view(f.owner, f.org)
  assert.deepEqual(
    own?.projects.map((row) => [row.installationId, row.repositoryId, row.owner, row.repo]),
    [[23, 45, 'studio', 'site']],
  )
  assert.deepEqual(
    own?.accounts.map((row) => [row.installationId, row.account, row.state, row.sites.length]),
    [
      [47, 'former', 'ready', 0],
      [23, 'studio', 'ready', 1],
    ],
  )
  // Nobody confirmed this project here. Whoever manages the website still changes it.
  await db.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [f.editor.subject])
  assert.deepEqual((await view(f.editor, f.org))?.projects, [])
  const changed = await app.write(f.editor, async (tx) => {
    const [scope] = await listScopes(tx, f.a)
    await bind(tx, scope!, 'start')
    const [project] = (await githubAccounts(tx, f.org, f.a))?.projects ?? []
    assert.ok(project)
    const site = { workspaceId: f.a, organizationId: scope!.org, root: '', revision: 4 }
    return change(tx, scope!, 3, { ...project, ...site, access: 'pull_request' })
  })
  assert.deepEqual([changed?.connection?.repo, changed?.connection?.access], ['site', 'pull_request'])
  const foreign = await view(f.other, f.foreignOrg)
  assert.deepEqual(
    foreign?.projects.map((row) => row.repo),
    ['website'],
  )
  assert.deepEqual(
    foreign?.accounts.map((row) => row.account),
    ['client'],
  )
  assert.equal(await view(f.other, f.org), null)
})
