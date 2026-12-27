import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { sqlState, type Principal } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { site } from './action-agent-fixture.ts'
import { setup } from '../setup.ts'
import { handovers } from './handover.ts'

type View = {
  canManage: boolean
  accounts: {
    installationId: number
    account: string
    state: string
    sites: { workspaceId: string; domain: string }[]
  }[]
  projects: { installationId: number; repositoryId: number; owner: string; repo: string }[]
  links: { workspaceId: string }[]
}
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex')
const forbidden = { code: 'forbidden' }

await test('an organization works with several GitHub accounts', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, owner, editor, reader, other } = t.fixture
  // The editor manages website a only, the reader reads.
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])

  const one = async <T>(run: Promise<{ rows: Record<string, unknown>[] }>) =>
    Object.values((await run).rows[0] ?? {})[0] as T
  const on = <T>(who: Principal, w: WorkspaceId, query: ReturnType<typeof sql>) =>
    site(t, who, w, 'start', (tx) => one<T>(tx.execute(query)))
  const accounts = (who: Principal, team: string, w: WorkspaceId | null = null) =>
    t.app.read(who, (tx) =>
      one<View | null>(tx.execute(sql`SELECT app.github_accounts(${team},${w}::uuid)`)),
    )
  const chosen = async (who: Principal, installation: number, w: WorkspaceId | null = null) =>
    (await accounts(who, org, w))?.projects
      .filter((row) => row.installationId === installation)
      .map((row) => row.repositoryId)
      .sort()
  // Both commands at the same time: the first one keeps its locks until the second waits.
  const meanwhile = async <T, U>(
    first: (hold: () => Promise<void>) => Promise<T>,
    second: () => Promise<U>,
  ) => {
    const reached = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const leading = first(() => {
      reached.resolve(undefined)
      return release.promise
    })
    await Promise.race([reached.promise, leading])
    const following = second().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    let waiting = false
    for (let i = 0; i < 100 && !waiting; i++) {
      const { rowCount } = await t.admin.query(
        'SELECT FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0',
      )
      waiting = !!rowCount
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    release.resolve(undefined)
    const results = [await leading, await following] as const
    assert.ok(waiting, 'the second command must wait for the first')
    return results
  }
  const project = (id: number, name: string) => ({
    repositoryId: id,
    owner: name,
    repo: 'website-' + id,
    baseBranch: 'main',
  })
  const confirm = (
    who: Principal,
    w: WorkspaceId,
    installation: number,
    name: string,
    ids: number[],
    all = false,
  ) =>
    on<string>(
      who,
      w,
      sql`SELECT app.confirm_github(${w},${installation},${name},'person',${all},${JSON.stringify(ids.map((id) => project(id, name)))}::jsonb)`,
    )
  const connect = (
    who: Principal,
    w: WorkspaceId,
    team: string,
    installationId: number,
    repositoryId: number,
    revision: number,
    hold = () => Promise.resolve(),
  ) =>
    site(t, who, w, 'start', async (tx) => {
      const settings = JSON.stringify({
        organizationId: team,
        workspaceId: w,
        installationId,
        repositoryId,
        owner: 'forged',
        repo: 'forged',
        baseBranch: 'x',
        root: '',
        access: 'merge',
        revision: revision + 1,
      })
      const result = await one<{
        connection: { owner: string; repo: string; access: string } | null
        revision: number
      } | null>(tx.execute(sql`SELECT app.set_repository(${w},${revision},${settings}::jsonb)`))
      await hold()
      return result
    })
  const card = (who: Principal, team: string) =>
    t.app.read(who, (tx) =>
      one<{ accessRevision: string; revision: number }>(tx.execute(sql`SELECT app.org_info(${team})`)),
    )
  const remove = async (
    who: Principal,
    team: string,
    installation: number,
    shown: string[],
    hold = () => Promise.resolve(),
  ) => {
    const { accessRevision, revision } = await card(who, team)
    return t.app.write(who, async (tx) => {
      const result = await one<string>(
        tx.execute(
          sql`SELECT app.remove_github(${team},${accessRevision},${revision},${installation},${'{' + shown.join(',') + '}'}::uuid[])`,
        ),
      )
      await hold()
      return result
    })
  }
  const guest = <T>(query: ReturnType<typeof sql>) => t.app.entry((tx) => one<T>(tx.execute(query)))
  const accept = (secret: string, installation: number, name: string, ids: number[]) =>
    guest<{ state: string }>(
      sql`SELECT app.accept_github(${digest(secret)},${installation},${name},'person',${JSON.stringify(ids.map((id) => project(id, name)))}::jsonb)`,
    ).then(({ state }) => state)

  await suite.test(
    'two accounts, one project per website, names never come from the browser',
    async () => {
      assert.equal(await confirm(owner, a, 1, 'studio', [11, 12]), 'stored')
      assert.equal(await confirm(owner, a, 2, 'alpenrad', [21]), 'stored')
      const first = await connect(owner, a, org, 1, 11, 0)
      assert.deepEqual([first?.connection?.owner, first?.connection?.repo], ['studio', 'website-11'])
      assert.equal((await connect(owner, b, org, 2, 21, 0))?.connection?.owner, 'alpenrad')
      const view = await accounts(owner, org)
      assert.deepEqual(
        view?.accounts.map((x) => [x.account, x.sites.map((s) => s.domain)]),
        [
          ['alpenrad', ['radhaus.example']],
          ['studio', ['garten.example']],
        ],
      )
      assert.equal(view?.projects.length, 3)
    },
  )
  await suite.test('an unconfirmed project cannot be connected', async () => {
    await assert.rejects(connect(owner, a, org, 1, 99, 1), forbidden)
    await assert.rejects(connect(owner, a, org, 7, 11, 1), forbidden)
  })
  await suite.test('another organization sees nothing and gets nothing', async () => {
    assert.equal(await accounts(other, org), null)
    assert.deepEqual((await accounts(other, foreignOrg))?.accounts, [])
    assert.equal(await confirm(other, c, 2, 'alpenrad', [21]), 'taken')
    await assert.rejects(connect(other, c, foreignOrg, 2, 21, 0), forbidden)
    await assert.rejects(remove(other, foreignOrg, 2, [b]), forbidden)
  })
  await suite.test('a manager of single websites sees only projects they confirmed', async () => {
    assert.deepEqual((await accounts(editor, org))?.projects, [])
    assert.deepEqual(
      (await accounts(editor, org))?.accounts.map((x) => x.account),
      ['studio'],
    )
    await assert.rejects(connect(editor, a, org, 1, 12, 1), forbidden)
    await assert.rejects(remove(editor, org, 1, [a]), forbidden)
    await assert.rejects(on(editor, a, sql`SELECT app.invite_github(${a},${digest('x')})`), forbidden)
    assert.equal(await accounts(reader, org), null)
  })
  await suite.test('whoever manages a website changes its project, whoever confirmed it', async () => {
    // Without the website nothing is offered, another website never gets it this way.
    assert.deepEqual(await chosen(editor, 1), [])
    assert.deepEqual(await chosen(editor, 1, a), [11])
    assert.deepEqual(await chosen(editor, 2, b), [])
    const changed = await connect(editor, a, org, 1, 11, 1)
    assert.deepEqual([changed?.connection?.repo, changed?.revision], ['website-11', 2])
  })
  await suite.test('confirmations of several people count side by side', async () => {
    const level = (value: string) =>
      t.admin.query('UPDATE app.membership SET level=$2 WHERE user_id=$1', [reader.subject, value])
    await level('manage')
    await confirm(editor, a, 1, 'studio', [13])
    assert.deepEqual(await chosen(owner, 1), [11, 12, 13])
    await confirm(reader, a, 1, 'studio', [12, 13])
    assert.deepEqual([await chosen(editor, 1), await chosen(reader, 1)], [[13], [12, 13]])
    // One person no longer sees it on GitHub, for the others nothing changes.
    await confirm(editor, a, 1, 'studio', [])
    assert.deepEqual([await chosen(editor, 1), await chosen(reader, 1)], [[], [12, 13]])
    assert.deepEqual(await chosen(owner, 1), [11, 12, 13])
    await confirm(reader, a, 1, 'studio', [])
    assert.deepEqual(await chosen(owner, 1), [11, 12])
    await level('read')
  })
  await suite.test('all offers confirmed projects only to authorized people', async () => {
    assert.equal(await confirm(owner, a, 3, 'cafe-linde', [], true), 'stored')
    assert.deepEqual(await chosen(owner, 3), [])
    assert.equal(await confirm(owner, a, 3, 'cafe-linde', [31], true), 'stored')
    const view = await accounts(owner, org)
    assert.equal(view?.accounts.find((x) => x.installationId === 3)?.state, 'all')
    assert.deepEqual(view?.projects.map((p) => p.installationId).sort(), [1, 1, 2, 3])
    await assert.rejects(connect(editor, a, org, 3, 31, 2), forbidden)
    await assert.rejects(connect(other, c, foreignOrg, 3, 31, 0), forbidden)
    await assert.rejects(connect(owner, a, org, 3, 32, 2), forbidden)
    await confirm(owner, a, 3, 'cafe-linde', [32])
    assert.deepEqual(await chosen(owner, 3), [32])
    await assert.rejects(connect(owner, a, org, 3, 31, 2), forbidden)
  })
  await suite.test(
    'a customer link shows two names, works once and ends with withdrawal, time and rights',
    async () => {
      const invite = (secret: string | null) =>
        on<string | null>(owner, a, sql`SELECT app.invite_github(${a},${secret && digest(secret)})`)
      assert.ok(Number(await invite('one')) > Date.now())
      const seen = await guest<Record<string, unknown>>(sql`SELECT app.github_invite(${digest('one')})`)
      assert.deepEqual(Object.keys(seen).sort(), ['domain', 'expiresAt', 'organization'])
      assert.equal((await accounts(owner, org))?.links.length, 1)
      assert.equal(await accept('wrong', 4, 'client', [41]), 'expired')
      assert.equal(await accept('one', 4, 'client', []), 'empty')
      // Whoever shares everything hands over exactly one project.
      const several = JSON.stringify([41, 42].map((id) => project(id, 'client')))
      await assert.rejects(
        guest(
          sql`SELECT app.accept_github(${digest('one')},4,'client','person',${several}::jsonb,true)`,
        ),
        (error: unknown) => sqlState(error) === '42501',
      )
      assert.deepEqual(await chosen(owner, 4), [])
      await confirm(owner, a, 4, 'client', [42])
      assert.equal(await accept('one', 4, 'client', [41]), 'shared')
      // Neither the link nor a later sign-in of its sender replaces the other list.
      assert.deepEqual(await chosen(owner, 4), [41, 42])
      await confirm(owner, a, 4, 'client', [42])
      assert.deepEqual(await chosen(owner, 4), [41, 42])
      assert.equal(await accept('one', 4, 'client', [41]), 'expired')
      assert.ok((await accounts(owner, org))?.projects.some((p) => p.owner === 'client'))
      await invite('two')
      await invite(null)
      assert.equal(await accept('two', 5, 'client2', [51]), 'expired')
      await invite('three')
      await t.admin.query('UPDATE app.repository_invite SET expires_at=1')
      assert.equal(await accept('three', 5, 'client2', [51]), 'expired')
      await invite('four')
      await t.admin.query("UPDATE app.membership SET level='read' WHERE user_id=$1", [owner.subject])
      assert.equal(await accept('four', 5, 'client2', [51]), 'expired')
    },
  )
  await suite.test('a customer link takes no account from another organization', async () => {
    await confirm(other, c, 6, 'foreign', [61])
    await on(owner, a, sql`SELECT app.invite_github(${a},${digest('five')})`)
    assert.equal(await accept('five', 6, 'foreign', [61]), 'taken')
  })
  await suite.test('a removal needs the shown websites and disconnects exactly these', async () => {
    assert.equal(await remove(owner, org, 2, []), 'conflict')
    assert.equal(await remove(owner, org, 2, [a]), 'conflict')
    assert.equal(await remove(owner, org, 2, [b]), 'ending')
    const view = await accounts(owner, org)
    assert.deepEqual(
      view?.accounts.find((x) => x.installationId === 2),
      { ...view?.accounts.find((x) => x.installationId === 2), state: 'ending', sites: [] },
    )
    assert.equal(view?.accounts.find((x) => x.account === 'studio')?.sites.length, 1)
    const open = () =>
      t.app.entry(async (tx) => (await tx.execute(sql`SELECT * FROM app.ending_github()`)).rows)
    assert.deepEqual(await open(), [{ organization: org, installation: '2' }])
    await t.app.entry((tx) => tx.execute(sql`SELECT app.end_github(2)`))
    assert.deepEqual(await open(), [])
    assert.ok(!(await accounts(owner, org))?.accounts.some((x) => x.installationId === 2))
    await assert.rejects(connect(owner, b, org, 2, 21, 2), forbidden)
  })
  await suite.test('a sign-in never brings back an account that is being removed', async () => {
    assert.equal(await confirm(owner, a, 8, 'late', [81]), 'stored')
    assert.equal(await remove(owner, org, 8, []), 'ending')
    assert.equal(await confirm(owner, a, 8, 'late', [81]), 'ending')
    // A customer does not either. Their link stays open instead of claiming success.
    await on(owner, a, sql`SELECT app.invite_github(${a},${digest('six')})`)
    assert.equal(await accept('six', 8, 'late', [81]), 'ending')
    assert.ok(await guest(sql`SELECT app.github_invite(${digest('six')})`))
    const view = await accounts(owner, org)
    assert.equal(view?.accounts.find((x) => x.installationId === 8)?.state, 'ending')
    assert.ok(!view?.projects.some((p) => p.installationId === 8))
    assert.equal(await remove(owner, org, 8, []), 'ending')
  })
  await suite.test('a new installation of the same account replaces the earlier one', async () => {
    assert.equal(await confirm(owner, a, 9, 'studio', [11, 12]), 'stored')
    const view = await accounts(owner, org)
    assert.equal(view?.accounts.find((x) => x.installationId === 1)?.state, 'gone')
    assert.deepEqual(
      view?.projects.filter((p) => p.owner === 'studio').map((p) => p.installationId),
      [9, 9],
    )
  })
  await suite.test(
    'a handover ends the connection, afterwards the new organization connects',
    async () => {
      assert.equal((await connect(owner, b, org, 9, 11, 2))?.connection?.owner, 'studio')
      const moved = await handovers(t).move([owner, org], [other, foreignOrg], b)
      const ended = await t.admin.query(
        'SELECT count(*)::integer AS n FROM app.repository_connection WHERE workspace_id=$1 AND enabled',
        [b],
      )
      assert.deepEqual(ended.rows, [{ n: 0 }])
      const result = await connect(other, moved, foreignOrg, 6, 61, 0)
      assert.equal(result?.connection?.owner, 'foreign')
      assert.ok(
        !(await accounts(owner, org))?.accounts.some((x) => x.sites.some((s) => s.workspaceId === b)),
      )
    },
  )
  await suite.test('a website that connects during a removal stops it', async () => {
    await confirm(editor, a, 10, 'parallel', [101])
    const [connected, removed] = await meanwhile(
      (hold) => connect(editor, a, org, 10, 101, 2, hold),
      () => remove(owner, org, 10, [a]),
    )
    assert.equal(connected?.connection?.owner, 'parallel')
    assert.deepEqual(removed, { value: 'conflict' })
    assert.equal(await remove(owner, org, 10, [a]), 'ending')
  })
  await suite.test('a removed account takes no website that waited for it', async () => {
    await confirm(editor, a, 11, 'parallel-two', [111])
    const [removed, connected] = await meanwhile(
      (hold) => remove(owner, org, 11, [], hold),
      () => connect(editor, a, org, 11, 111, 4),
    )
    assert.equal(removed, 'ending')
    assert.equal((connected as { error?: { code?: string } }).error?.code, 'forbidden')
    const { rows } = await t.admin.query(
      'SELECT enabled,revision FROM app.repository_connection WHERE workspace_id=$1',
      [a],
    )
    assert.deepEqual(rows, [{ enabled: false, revision: 4 }])
  })
  await suite.test('the tables have no direct access', async () => {
    for (const table of ['repository_project', 'repository_confirmation', 'repository_invite'])
      await assert.rejects(
        t.app.read(owner, (tx) => tx.execute(sql.raw('SELECT * FROM app.' + table))),
        forbidden,
      )
  })
})
