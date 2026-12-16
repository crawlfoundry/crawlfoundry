import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { issueCode } from '@crawlfoundry/database/operator'
import { digest } from '@crawlfoundry/core'

const owner = { email: 'one@installation.example', password: secret(), organization: 'Studio' }
for (const scenario of ['long name', 'policy', 'paused', 'epoch'] as const) {
  await test('owner bootstrap and session protection · ' + scenario, async () => {
    await using t = await blankInstallation({ worker: false })
    const admin = new Client({ connectionString: t.urls.migrate })
    const request = (action: string, data: unknown) =>
      fetch(t.origin + '/api/v1/' + action, {
        method: 'POST',
        headers: { origin: t.origin, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
    await admin.connect()
    try {
      const code = await issueCode(t.urls.migrate, t.epoch)
      if (scenario === 'long name') {
        assert.equal(
          (await request('setup', { ...owner, email: 'a'.repeat(151) + '@owner.example', code })).status,
          400,
        )
        assert.equal((await request('setup', { ...owner, code })).status, 200)
      } else if (scenario === 'policy') {
        await admin.query('BEGIN')
        await admin.query('SELECT FROM app.installation FOR UPDATE')
        const result = request('setup', { ...owner, code })
        let blocked = false
        for (let i = 0; i < 150 && !blocked; i++) {
          blocked =
            (
              await admin.query(
                'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
              )
            ).rowCount !== 0
          if (!blocked) await delay(20)
        }
        await admin.query("UPDATE app.installation SET policy='{}';COMMIT")
        assert.ok(blocked, 'must wait on the installation row')
        assert.equal((await result).status, 403)
        assert.equal((await admin.query('SELECT FROM auth."user"')).rowCount, 0)
        assert.equal(
          (await admin.query('SELECT FROM app.installation WHERE setup_hash=$1', [digest(code)]))
            .rowCount,
          1,
        )
      } else {
        assert.equal((await request('setup', { ...owner, code })).status, 200)
        await admin.query(
          scenario === 'paused'
            ? 'UPDATE app.installation SET paused=true'
            : 'UPDATE app.installation SET epoch=gen_random_uuid()',
        )
        await admin.query('DELETE FROM auth.session')
        const login = await request('login', { email: owner.email, password: owner.password })
        assert.equal(login.status, 503)
        assert.equal(login.headers.has('set-cookie'), false)
        assert.equal((await admin.query('SELECT FROM auth.session')).rowCount, 0)
      }
    } finally {
      await admin.end()
    }
  })
}
