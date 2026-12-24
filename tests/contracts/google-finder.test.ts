import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { AccountList, GoogleFound, OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult, DailyState, SourceState } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { googleFixture } from '../google.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

await test('the matching property is found in every account a person may use', async (suite) => {
  const { providers, calls, property, state } = googleFixture()
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ providers, worker: false }))
  const owner = await featureClient(t, 'owner'),
    reader = await featureClient(t, 'reader'),
    editor = await featureClient(t, 'editor'),
    other = await featureClient(t, 'other')
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const { a, b, c } = t.fixture
  const part = 'https://garten.example/shop/'
  const plain = 'http://garten.example/'
  state.accounts = {}
  state.expired = new Set()
  const accounts = state.accounts
  const reads = () => calls.filter((path) => path === '/webmasters/v3/sites').length
  const find = async (fresh = false, client = owner, site = a) =>
    GoogleFound.parse(await ok(await client.call('google/find', { provider: 'gsc', fresh }, site)))
  const sign = async (code: string, body: Record<string, unknown>, client = owner) => {
    const { url } = OAuthStart.parse(await ok(await client.call('google/begin', body)))
    const query = new URLSearchParams({ state: new URL(url).searchParams.get('state') ?? '', code })
    const response = await client.callback(query)
    assert.equal(response.status, 303)
    return new URLSearchParams(response.headers.get('location')?.split('?')[1]).get('google') ?? ''
  }
  const add = (name: string, client = owner, shared = false) =>
    sign('fixture-gsc-' + name, { provider: 'gsc', label: 'Konto ' + name, shared }, client)
  const connect = async (account: string, target: string, replace?: string) =>
    ConnectResult.parse(
      await ok(
        await owner.call('sources/connect', {
          request: randomUUID(),
          input: { login: { provider: 'gsc', account }, target, ...(replace ? { replace } : {}) },
        }),
      ),
    )

  await suite.test('no account answers at once and asks Google nothing', async () => {
    const empty = await find()
    assert.equal(empty.configured, true)
    assert.deepEqual([empty.accounts, empty.matches, empty.failures], [[], [], []])
    assert.equal(calls.length, 0)
    for (const client of [reader, editor])
      await expectProblem(await client.call('google/find', { provider: 'gsc', fresh: false }), 403)
    await expectProblem(await other.call('google/find', { provider: 'gsc', fresh: false }, a), 404)
    await expectProblem(await owner.call('google/find', { provider: 'gsc' }), 400)
  })
  accounts.a = { sites: [part, 'sc-domain:other.example', plain, 'https://www.garten.example/'] }
  accounts.b = { sites: ['https://garten.example/', property] }
  const first = await add('a')
  const second = await add('b')
  await suite.test(
    'the domain property leads, a directory comes last and is named as a part',
    async () => {
      const before = reads()
      const { matches, failures, current } = await find()
      assert.deepEqual(
        matches.map((row) => [row.target, row.reach, row.account]),
        [
          [property, 'domain', second],
          ['https://garten.example/', 'https', second],
          [plain, 'http', first],
          [part, 'part', first],
        ],
      )
      assert.deepEqual(failures, [])
      assert.equal(current, null)
      assert.equal(reads(), before + 2)
      // A second opening within a minute repeats the answer, the icon asks again.
      await find()
      assert.equal(reads(), before + 2)
      await find(true)
      assert.equal(reads(), before + 4)
    },
  )
  await suite.test('one failing account never hides the others and is told apart', async () => {
    state.expired?.add('a')
    const expired = await find(true)
    assert.deepEqual(expired.failures, [{ account: first, issue: 'access' }])
    assert.equal(expired.matches[0]?.target, property)
    state.expired?.clear()
    for (const [answer, issue] of [
      [{ refuse: 503 }, 'unavailable'],
      [{ refuse: 429 }, 'quota'],
      [{ refuse: 403, reason: 'userRateLimitExceeded' }, 'quota'],
      [{ refuse: 403, reason: 'accessNotConfigured' }, 'setup'],
    ] as const) {
      accounts.a = answer
      const result = await find(true)
      assert.deepEqual(result.failures, [{ account: first, issue }])
      assert.equal(result.matches.length, 2)
    }
    // A failure is never remembered. The next opening asks Google again.
    accounts.a = { sites: [] }
    assert.deepEqual((await find()).failures, [])
  })
  await suite.test('never more than four accounts are read at once', async () => {
    const extra: string[] = []
    for (const name of ['d', 'e', 'f', 'g', 'h']) extra.push(await add(name))
    let open = 0
    let peak = 0
    const full = Promise.withResolvers<void>()
    const limit = setTimeout(full.resolve, 5000)
    // Every read waits until four are open. A fifth would raise the peak meanwhile.
    state.hold = async () => {
      peak = Math.max(peak, ++open)
      if (open === 4) setTimeout(full.resolve, 200)
      await full.promise
      open--
    }
    await find(true)
    clearTimeout(limit)
    delete state.hold
    assert.equal(peak, 4)
    for (const account of extra)
      await ok(await owner.call('google/forget', { provider: 'gsc', account }))
  })
  await suite.test('a private account of a colleague never appears, not even as a failure', async () => {
    await pg.query(
      `UPDATE app.membership SET level='manage',scope='all' WHERE user_id=$1 AND organization_id=$2`,
      [editor.data.identity.subject, t.fixture.org],
    )
    const manager = await featureClient(t, 'editor')
    const nothing = await find(false, manager)
    assert.deepEqual([nothing.accounts, nothing.matches, nothing.failures], [[], [], []])
    const change = { provider: 'gsc', account: second, label: 'Agentur', shared: true }
    await expectProblem(await manager.call('google/change', change), 403)
    await expectProblem(await manager.call('google/begin', { provider: 'gsc', renew: second }), 403)
    await expectProblem(await other.call('google/change', change, c), 403)
    await expectProblem(await other.call('google/begin', { provider: 'gsc', renew: second }, c), 403)
    const list = AccountList.parse(await ok(await owner.call('google/change', change)))
    assert.deepEqual(
      list.accounts.filter((row) => row.id === second).map((row) => [row.label, row.shared, row.own]),
      [['Agentur', true, true]],
    )
    const shared = await find(false, manager)
    assert.deepEqual([...new Set(shared.matches.map((row) => row.account))], [second])
    // Sharing lends the account. Its name, sharing and sign-in stay with its person.
    assert.equal(shared.accounts[0]?.own, false)
    await expectProblem(await manager.call('google/change', { ...change, shared: false }), 403)
    await expectProblem(await manager.call('google/begin', { provider: 'gsc', renew: second }), 403)
    await ok(await owner.call('google/change', { ...change, shared: false }))
    // The answer of a moment ago is not repeated once the account is private again.
    assert.deepEqual((await find(false, manager)).matches, [])
  })
  await suite.test('a renewed sign-in repairs the account and every connection in place', async () => {
    const connected = await connect(second, property)
    assert.ok(connected.ok && connected.state.source)
    const { source } = connected.state
    const daily = { id: source.id, feature: 'googleSearch' }
    const plan = async (action: string, version?: string | null) =>
      DailyState.parse(
        await ok(
          await owner.call('sources/schedule', {
            ...daily,
            action,
            ...(version === undefined ? {} : { version }),
          }),
        ),
      )
    assert.equal((await plan('enable', (await plan('status')).version)).mode, 'on')
    // Sharing and renaming do not stop a plan of the person who owns the account.
    for (const shared of [true, false]) {
      await ok(
        await owner.call('google/change', {
          provider: 'gsc',
          account: second,
          label: 'Agentur',
          shared,
        }),
      )
      assert.equal((await plan('status')).mode, 'on')
    }
    assert.equal((await find()).current, second)
    state.expired?.add('b')
    assert.deepEqual((await find(true)).failures, [{ account: second, issue: 'access' }])
    accounts.n = { sites: [property] }
    const renewed = await sign('fixture-gsc-n', { provider: 'gsc', renew: second })
    assert.equal(renewed, second)
    const after = await find()
    assert.deepEqual(after.failures, [])
    assert.equal(after.current, second)
    assert.equal(after.accounts.length, 2)
    assert.equal(after.accounts.find((row) => row.id === second)?.label, 'Agentur')
    const status = SourceState.parse(await ok(await owner.call('sources/googleSearch')))
    assert.equal(status.source?.id, source.id)
    assert.equal(status.canRefresh, true)
    assert.equal((await plan('status')).mode, 'on')
    await pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [source.id])
    const refreshed = SourceState.parse(
      await ok(await owner.call('sources/refresh', { ...daily, automatic: false })),
    )
    assert.equal(refreshed.source?.failure, null)
    // A cancelled renewal leaves the account as it was.
    const { url } = OAuthStart.parse(
      await ok(await owner.call('google/begin', { provider: 'gsc', renew: second })),
    )
    const cancelled = await owner.callback(
      new URLSearchParams({
        state: new URL(url).searchParams.get('state') ?? '',
        error: 'access_denied',
      }),
    )
    assert.match(cancelled.headers.get('location') ?? '', /google=cancelled$/)
    assert.equal((await find(true)).matches[0]?.account, second)
    // A replacement keeps to the connected property, whichever account is chosen.
    accounts.a = { sites: ['https://garten.example/', property] }
    await expectProblem(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: {
          login: { provider: 'gsc', account: first },
          target: 'https://garten.example/',
          replace: source.id,
        },
      }),
      409,
    )
    const replaced = await connect(first, property, source.id)
    assert.ok(replaced.ok)
    assert.equal((await find(true)).current, first)
  })
  await suite.test('a removed account drops out of an answer that is still on its way', async () => {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    state.hold = () => {
      entered.resolve()
      return resume.promise
    }
    const answer = find(true)
    await entered.promise
    await ok(await owner.call('google/forget', { provider: 'gsc', account: second }))
    delete state.hold
    resume.resolve()
    const { accounts: left, matches, failures } = await answer
    assert.deepEqual(
      left.map((row) => row.id),
      [first],
    )
    assert.ok(matches.length > 0 && matches.every((row) => row.account === first))
    assert.deepEqual(failures, [])
    assert.deepEqual((await find(false, owner, b)).matches, [])
  })
})
