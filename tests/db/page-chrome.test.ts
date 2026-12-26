import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentServer } from '../agent.ts'
import { prepare } from '../capabilities/audit.ts'
import { setup } from '../setup.ts'

await test('page details name what Chrome users wait on the page', async () => {
  await using t = await setup()
  const { a, org, customerA, owner } = t.fixture
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const asked = { site: a, url: '/werkzeug', sections: ['chrome_speed'] }
  const none = await server.call(program, 'page_details', asked)
  assert.deepEqual(none.body.missing, [{ fields: ['sections.chrome_speed'], reason: 'not_measured' }])
  await t.admin.query(
    `WITH s AS (INSERT INTO data.chrome_speed(workspace_id,host,path,device,origin,checked_at)
      SELECT id,domain,'/werkzeug','all','https://'||domain,$2 FROM app.workspace WHERE id=$1 RETURNING id)
    INSERT INTO data.chrome_speed_week SELECT id,'2026-11-22','2026-12-19','{"lcp":[2412,800,50],"cls":[0.12,800,50]}' FROM s`,
    [a, Date.now()],
  )
  const { body } = await server.call(program, 'page_details', asked)
  assert.partialDeepStrictEqual(body, {
    data: {
      sections: {
        chrome_speed: { from: '2026-11-22', to: '2026-12-19', lcp: 2412, inp: null, cls: 0.12 },
      },
    },
  })
})
