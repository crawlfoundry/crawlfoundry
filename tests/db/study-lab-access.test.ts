import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { setup } from '../setup.ts'
import { signIn, undoing } from './route-access-fixture.ts'
import { accessServer } from './route-access-server.ts'
import { expiredComparisons, studyObjects, studyRequests } from './route-access-study.ts'

// The routes of the deep analysis and content comparisons beyond the roles in route-access.test.ts:
// another website, a switched-off area and a program that shows up at a door for people.
const content = /rasen|wildrosen|feature:tables|SUM\(A1\)|25 Euro/i

await test('studies and comparisons stay behind their website, their modules and the sign-in', async (suite) => {
  await using t = await setup()
  const { a, b, org } = t.fixture
  const sessions = await signIn(t)
  const { db, state } = undoing(t.app)
  await using servers = new AsyncDisposableStack()
  const server = await accessServer(t, db, sessions, 'full')
  servers.defer(() => server.close())
  const study = await studyObjects(t, sessions)
  const previewId = (await expiredComparisons(t, sessions)).get('owner')
  assert.ok(previewId)
  const requests = Object.entries(studyRequests({ study }, previewId))
  state.keep = false
  const send = (key: string, site: WorkspaceId, headers = {}) => {
    const [, sample = {}] = requests.find(([name]) => name === key) ?? assert.fail(key)
    const [method = '', route = ''] = key.split(' ')
    const path = route
      .replace(/^site/, '/api/v1/workspaces/' + site)
      .replace(':id', () => sample.at?.id ?? assert.fail(key))
    return server.send(sessions.owner, method, path + (sample.query ?? ''), sample.body, headers)
  }
  const keys = requests.map(([key]) => key)
  assert.equal(keys.filter((key) => key.includes('/studies')).length, 14)
  assert.equal(keys.filter((key) => key.includes('/comparisons/')).length, 11)

  await suite.test('the owner of the website gets past every check', async () => {
    for (const key of keys) {
      const { status, text } = await send(key, a)
      assert.ok(status < 300 || status === 409 || status === 503, `${key} ${String(status)} ${text}`)
    }
  })
  await suite.test('another website of the same organization knows none of it', async () => {
    // What needs no run answers there about that website only. A purchase asks for
    // its price or its preview first and names no run either way.
    const free = /studies$|studies\/(?:notices|watch)$|comparisons\/(?:list|preview)$/
    for (const key of keys) {
      const { status, text } = await send(key, b)
      assert.doesNotMatch(text, content, key)
      if (!free.test(key) || /POST site.competitors.studies(?:.watch)?$/.test(key))
        assert.equal(status, 404, key + ' ' + text)
    }
    for (const key of ['GET site/competitors/studies', 'POST site/documents/comparisons/list'])
      assert.match((await send(key, b)).text, /"total":0/)
  })
  await suite.test('without visibility comparisons stay readable without AI columns', async () => {
    await t.admin.query('UPDATE app.organization SET disabled_modules=$2 WHERE id=$1', [
      org,
      ['visibility'],
    ])
    try {
      const { status, text } = await send('POST site/documents/comparisons/read', a)
      assert.equal(status, 200)
      assert.match(text, /"visibility":false/)
      assert.match(text, /"answers":\[\]/)
    } finally {
      await t.admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
    }
  })
  await suite.test('a program is refused, whatever session it carries', async () => {
    for (const key of keys) {
      const { status, text } = await send(key, a, { Authorization: 'Bearer cf_' + 'A'.repeat(43) })
      assert.ok([401, 403].includes(status), `${key} ${String(status)}`)
      assert.doesNotMatch(text, content, key)
    }
  })
  await suite.test('a switched-off area closes reading and writing', async () => {
    const closes = {
      keywords: keys.filter((key) => key.includes('/studies')),
      agents: ['POST site/documents/comparisons/task'],
      content: keys.filter((key) => key.includes('/comparisons/')),
    }
    for (const [module, closed] of Object.entries(closes)) {
      const set = (list: string[]) =>
        t.admin.query('UPDATE app.organization SET disabled_modules=$2 WHERE id=$1', [org, list])
      await set([module])
      for (const key of closed) {
        const { status, text } = await send(key, a)
        assert.equal(status, 403, `${module} ${key} ${text}`)
        assert.doesNotMatch(text, content, key)
      }
      await set([])
    }
  })
})
