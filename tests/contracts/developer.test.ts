import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { schemaLevel } from '@crawlfoundry/database/migrate'
import { upgradeDeveloper } from '../../tools/developer-update.ts'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Capabilities } from '@crawlfoundry/contracts/session'
import { issueCode } from '@crawlfoundry/database/operator'
import { developer } from '../../tools/local.ts'
import { developerPostgres, freePort, root, secret } from '../../tools/postgres.ts'

await test('the local developer installation keeps its owner and browser session across a clean restart, isolated from the sample', async () => {
  const staging = join(root, '.agent-work', 'staging', 'developer-test')
  await mkdir(staging, { recursive: true })
  const parent = await realpath(staging)
  const home = await mkdtemp(join(parent, 'local-'))
  const port = await freePort()
  const origin = 'http://127.0.0.1:' + port
  const get = (path: string, cookie = '') => fetch(origin + '/api/v1/' + path, { headers: { cookie } })
  const post = (path: string, body: unknown) =>
    fetch(origin + '/api/v1/' + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const owner = { email: 'private@operator.example', password: secret() }
  try {
    let cookie = ''
    let id = ''
    {
      await using runtime = await developer(home, port)
      const capabilities = Capabilities.parse(await (await get('capabilities')).json())
      assert.equal(capabilities.demo, false)
      assert.equal(capabilities.sample, false)
      assert.equal(capabilities.setup, true)
      assert.equal((await post('demo', { profile: 'owner' })).status, 404)
      const code = await issueCode(runtime.urls.migrate, runtime.epoch)
      const claimed = await post('setup', { code, ...owner, organization: 'Privat' })
      assert.equal(claimed.status, 200)
      cookie = claimed.headers
        .getSetCookie()
        .map((s) => s.split(';')[0])
        .join('; ')
      assert.ok(cookie.startsWith('cfdev.'))
      const dashboard = Dashboard.parse(await (await get('dashboard', cookie)).json())
      id = dashboard.sites[0]?.workspaceId ?? ''
      assert.ok(id)
    }
    {
      await using runtime = await developer(home, port)
      assert.equal(Capabilities.parse(await (await get('capabilities')).json()).setup, false)
      await assert.rejects(issueCode(runtime.urls.migrate, runtime.epoch))
      assert.equal((await get('dashboard', cookie.replaceAll('cfdev.', 'cf.'))).status, 401)
      const dashboard = Dashboard.parse(await (await get('dashboard', cookie)).json())
      assert.equal(dashboard.sites[0]?.workspaceId, id)
      assert.equal((await post('login', owner)).status, 200)
      await assert.rejects(upgradeDeveloper(home), /already in use/)
      await assert.rejects(developer(home, await freePort()), /already in use/)
    }
    // A previous app may have exited without stopping its private postmaster.
    // Reconnect only while it is idle, preserving the original session.
    {
      await using detached = await developerPostgres(home)
      const other = new Client({ connectionString: detached.urls.migrate })
      await other.connect()
      try {
        await assert.rejects(developer(home, port), /already in use/)
        assert.equal((await other.query('SELECT 1')).rowCount, 1)
      } finally {
        await other.end()
      }
      {
        await using runtime = await developer(home, port)
        assert.equal(runtime.epoch, detached.epoch)
        const dashboard = Dashboard.parse(await (await get('dashboard', cookie)).json())
        assert.equal(dashboard.sites[0]?.workspaceId, id)
        await assert.rejects(developer(home, await freePort()), /already in use/)
      }
      const query = async (sql: string, values: string[] = []) => {
        const db = new Client({ connectionString: detached.urls.migrate })
        await db.connect()
        try {
          return await db.query(sql, values)
        } finally {
          await db.end()
        }
      }
      const copies = () => query("SELECT FROM pg_database WHERE starts_with(datname, 'cf_checkpoint_')")
      assert.equal(await upgradeDeveloper(home), undefined)
      assert.equal((await copies()).rowCount, 0)
      // Reproduce an update that committed its SQL and exited before restart.
      const key = randomUUID()
      const name =
        'cf_checkpoint_' + key.replaceAll('-', '') + '_' + (schemaLevel - 1) + '_' + schemaLevel
      const previous = [2, 4, 3, 5].map((age) => {
        const event = randomUUID()
        return {
          event,
          age,
          copy:
            'cf_checkpoint_' + event.replaceAll('-', '') + '_' + (schemaLevel - age) + '_' + schemaLevel,
        }
      })
      {
        await using updater = await developerPostgres(home, 'update')
        await assert.rejects(developer(home, port), /already in use/)
        assert.ok(updater.checkpoint)
        await assert.rejects(updater.checkpoint('cf_development'), /Unexpected/)
        await updater.checkpoint(name)
        for (const { copy } of previous) await updater.checkpoint(copy)
      }
      assert.equal(
        (
          await query(
            `SELECT FROM pg_database
        WHERE datname=$1 AND NOT datallowconn AND NOT has_database_privilege('cf_app', datname, 'TEMP')
        AND has_database_privilege('cf_app', datname, 'CONNECT')`,
            [name],
          )
        ).rowCount,
        1,
      )
      await query('UPDATE app.installation SET paused=true')
      await assert.rejects(upgradeDeveloper(home), /another operation/)
      for (const { event, age } of previous)
        await query(
          `INSERT INTO app.system_event(id,at,event,target)
           VALUES($1,floor(extract(epoch FROM clock_timestamp())*1000)-$2::bigint,'update_started',$3)`,
          [event, String(age * 1000), age === 5 ? randomUUID() : detached.epoch],
        )
      await assert.rejects(developer(home, port), /Installation paused/)
      assert.equal((await copies()).rowCount, 5)
      await query(
        `INSERT INTO app.system_event(id,at,event,target)
        VALUES($1,floor(extract(epoch FROM clock_timestamp())*1000),'update_started',$2)`,
        [key, detached.epoch],
      )
      assert.equal(await upgradeDeveloper(home), name)
      assert.equal(await upgradeDeveloper(home), undefined)
      assert.equal((await copies()).rowCount, 5)
      await using again = await developer(home, port)
      assert.equal(again.epoch, detached.epoch)
      assert.equal((await get('dashboard', cookie)).status, 200)
      const remaining = await query(
        "SELECT datname FROM pg_database WHERE starts_with(datname,'cf_checkpoint_')",
      )
      assert.deepEqual(
        new Set(remaining.rows.map((row: { datname: string }) => row.datname)),
        new Set([name, ...previous.filter(({ age }) => age !== 4).map(({ copy }) => copy)]),
      )
    }
  } finally {
    const actual = await realpath(home)
    assert.ok(
      actual === home && dirname(actual) === parent && actual.startsWith(join(parent, 'local-')),
      'Unexpected test directory',
    )
    await rm(actual, { recursive: true, maxRetries: 8, retryDelay: 200 })
  }
})
