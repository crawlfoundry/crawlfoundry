import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  ActivityDaysRequest,
  ActivityOverviewRequest,
  type ActivityDay,
} from '@crawlfoundry/contracts/activity'
import { organizationService } from '@crawlfoundry/core'
import {
  organizations,
  readActivityDays,
  readActivityOverview,
  type Principal,
} from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { history, past } from './spending-fixture.ts'

const hour = 3_600_000
const denied = { code: 'forbidden' }
const berlin = 'Europe/Berlin'
// The calendar day by the platform, not by the database that is under test.
const dayIn = (zone: string) => {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })
  return (time: number) => format.format(time)
}
const offset = (zone: string, time: number) =>
  new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' })
    .format(time)
    .split('GMT')[1]
// A zone whose clock changed in the period, if any did at this time of the year.
const moved =
  [
    berlin,
    'America/New_York',
    'America/Santiago',
    'Australia/Lord_Howe',
    'Africa/Casablanca',
    'Africa/Cairo',
  ].find((zone) => offset(zone, Date.now()) !== offset(zone, Date.now() - 58 * 24 * hour)) ?? berlin

const overview = (
  t: TestSystem,
  input: object = {},
  who: Principal = t.fixture.owner,
  org = t.fixture.org,
) =>
  t.app.read(who, (tx) =>
    readActivityOverview(tx, org, ActivityOverviewRequest.parse({ zone: berlin, period: 30, ...input })),
  )
const days = (
  t: TestSystem,
  input: object = {},
  who: Principal = t.fixture.owner,
  org = t.fixture.org,
) =>
  t.app.read(who, (tx) =>
    readActivityDays(tx, org, ActivityDaysRequest.parse({ zone: berlin, period: 30, ...input })),
  )

function writer(t: TestSystem, workspace: string = t.fixture.a, customer = t.fixture.customerA) {
  const { org, owner } = t.fixture
  return history(t.admin, {
    organization: org,
    workspace,
    customer,
    epoch: t.epoch,
    actor: owner.subject,
  })
}
async function event(t: TestSystem, time: number, input: object = {}) {
  const row = {
    action: 'rename',
    actor: t.fixture.owner.subject,
    subject: null,
    target: null,
    organization: t.fixture.org,
    ...input,
  }
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO app.organization_event(id,organization_id,at,action,actor,subject,target,before,after)
     VALUES($1,$2,$3,$4,$5,$6,$7,'Alt','Neu')`,
    [id, row.organization, time, row.action, row.actor, row.subject, row.target],
  )
  return id
}
await test('operator issues are masked in activity, history and search without changing the event', async () => {
  await using t = await setup()
  const { owner, reader, org } = t.fixture
  const target = 'provider_balance'
  const id = await event(t, Date.now(), { action: 'operatorIssue', target })
  const other = await event(t, Date.now(), { target: 'Unchanged' })
  for (const operator of [reader, owner]) {
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
    const shown = operator === owner ? target : 'payer'
    const changes = (await days(t)).days.flatMap((day) => day.changes)
    assert.equal(changes.find((row) => row.id === id)?.target, shown)
    assert.equal(changes.find((row) => row.id === other)?.target, 'Unchanged')
    assert.equal((await days(t, { term: target })).days.length, operator === owner ? 1 : 0)
    const history = await t.app.read(owner, (tx) => organizations.log(tx, org, 1))
    assert.equal(history.events.find((row) => row.id === id)?.target, shown)
    const timeline = await t.app.read(owner, (tx) =>
      organizations.timeline(tx, org, { category: 'organization', term: shown }),
    )
    assert.equal(timeline.total, 1)
    assert.partialDeepStrictEqual(timeline.rows[0], { id, target: shown })
  }
  const stored = await t.admin.query('SELECT target FROM app.organization_event WHERE id=$1', [id])
  assert.deepEqual(stored.rows, [{ target }])
})

async function task(t: TestSystem, created: number, input: { by?: string; decided?: number } = {}) {
  const id = randomUUID()
  const { a, owner } = t.fixture
  await t.admin.query(
    `INSERT INTO data.work_package(workspace_id,id,created_at,creator,fingerprint,decision,decided_at,decided_by,number)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      a,
      id,
      created,
      input.by ?? owner.subject,
      randomBytes(32).toString('hex'),
      input.decided ? 'applied' : null,
      input.decided ?? null,
      input.decided ? owner.subject : null,
      Math.floor(Math.random() * 1e9),
    ],
  )
  return id
}
const jobCount = (day: ActivityDay) => day.jobs.reduce((sum, item) => sum + item.count, 0)

await test('whole local days follow each other without gaps or repeats, also when the clock changes', async () => {
  await using t = await setup()
  const add = writer(t)
  const local = dayIn(moved)
  const now = Date.now()
  const expected = new Map<string, number>()
  await past(t.admin, async () => {
    // Every five hours, so midnight is approached from both sides on many days.
    for (let time = now - 1000; time > now - 57 * 24 * hour; time -= 5 * hour) {
      await add.audit({ start: time, end: time + 500 })
      await event(t, time)
      expected.set(local(time), (expected.get(local(time)) ?? 0) + 1)
    }
  })
  const view = await overview(t, { zone: moved, period: 60 })
  assert.equal(view.days.length, 60)
  assert.equal(view.days.at(-1)?.date, local(now))
  for (const [i, day] of view.days.entries()) {
    if (i) assert.equal(Date.parse(day.date) - Date.parse(view.days[i - 1]!.date), 24 * hour)
    assert.equal(day.changes, expected.get(day.date) ?? 0, day.date)
    assert.deepEqual(day.states, expected.has(day.date) ? { completed: expected.get(day.date) } : {})
  }
  assert.equal(view.first, [...expected.keys()].at(-1))

  const seen: string[] = []
  let before: string | undefined
  for (;;) {
    const page = await days(t, { zone: moved, period: 60, ...(before && { before }) })
    seen.push(...page.days.map((day) => day.date))
    for (const day of page.days) {
      assert.equal(day.changeCount, expected.get(day.date))
      assert.equal(jobCount(day), expected.get(day.date))
    }
    assert.equal(page.remaining, expected.size - seen.length)
    if (!page.remaining) break
    assert.equal(page.days.length, 10)
    before = page.days.at(-1)!.date
  }
  assert.deepEqual(seen, [...expected.keys()])
  const [bar] = (await days(t, { zone: moved, period: 60, day: seen[3], group: 'changes' })).days
  assert.deepEqual([bar?.date, bar?.changeCount, bar?.jobs.length], [seen[3], expected.get(seen[3]!), 0])
})

await test('one row per kind of job, filters and search agree with the overview', async () => {
  await using t = await setup()
  const { a, b, customerB, owner, editor, org } = t.fixture
  const now = Date.now()
  const time = now - 26 * hour
  const garden = writer(t)
  const bikes = writer(t, b, customerB)
  const agent = randomUUID()
  await t.admin.query(
    `INSERT INTO app.agent(id,organization_id,type,role,name,instructions,work_types,pace,state,budget_cents,model_policy,revision,
       created_by,created_at) VALUES($1,$2,'custom','maker','Texte für den Garten','','{}','daily','active',1,'auto',1,$3,1)`,
    [agent, org, 'user:' + owner.subject],
  )
  const made = await past(t.admin, async () => {
    for (let i = 0; i < 61; i++)
      await garden.keywords({ start: time + i, end: time + i + 5, kind: 'serp' })
    await garden.keywords({
      start: time,
      end: time + 5,
      kind: 'serp',
      state: 'failed',
      actor: editor.subject,
    })
    await garden.keywords({ start: time, end: time + 5, kind: 'serp', client: 'claude' })
    await bikes.market({ start: time, end: time + 5, usd: '0.02' })
    await bikes.query({ start: time, end: time + 5, planned: true })
    await bikes.query({ start: now - 8 * 60_000 })
    const ids = {
      gone: await event(t, time, { actor: 'deleted-person', target: 'Ärmel GmbH' }),
      site: await event(t, time, { action: 'assign', subject: b, target: 'radhaus.example' }),
      agent: await task(t, time, { by: 'agent:' + agent }),
      audit: await task(t, time, { decided: time + 1000 }),
      search: await task(t, time),
      gap: await task(t, time),
    }
    const brief = randomUUID()
    await t.admin.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       VALUES($1,'openrouter',1,1,$2,$2)`,
      [brief, time],
    )
    await t.admin.query(
      `INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,result,created_at,
         maximum_cents,charged_cents,settled_at) VALUES($1,$2,$3,$4,$5,true,'stored','ready',$6,1,1,$6)`,
      [brief, a, org, t.fixture.customerA, owner.subject, time],
    )
    const kept = now + 1000 * hour
    await t.admin.query(
      `INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,kind,summary,brief_version)
       VALUES($1,$2,1,$3,$4,'created','Titel kürzen',0)`,
      [a, ids.agent, time, 'agent:' + agent],
    )
    // The audit behind the evidence is older than the period.
    const operation = await garden.audit({ start: now - 40 * 24 * hour, end: now - 40 * 24 * hour + 1 })
    await t.admin.query(
      `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,
         coverage,source,next_action,number)
       SELECT result_id,workspace_id,id,created_at,'garten.example',1,3,3,0,'complete','crawl','none',1
       FROM jobs.operation WHERE id=$1`,
      [operation],
    )
    await t.admin.query(
      `INSERT INTO data.evidence(id,workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position)
       SELECT gen_random_uuid(),$1,$2,result_id,$3,$4,true,'baseline','{"rule":"title_missing","path":"/rosen"}',0
       FROM jobs.operation WHERE id=$5`,
      [a, ids.audit, time, kept, operation],
    )
    await t.admin.query(
      `INSERT INTO data.search_evidence(id,workspace_id,package_id,baseline,checked_at,expires_at,binding,snapshot)
       VALUES(gen_random_uuid(),$1,$2,true,$3,$4,$5,'{"criterion":"clicks","query":"geheim","url":"https://garten.example/"}')`,
      [a, ids.search, time, now - 1, 'a'.repeat(64)],
    )
    await t.admin.query(
      `INSERT INTO data.data_evidence(id,workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,document_id,snapshot)
       SELECT gen_random_uuid(),$1,$2,'market',true,$3,$4,'baseline',NULL,'{"source":"market","keyword":"rosen schneiden"}'`,
      [a, ids.gap, time, kept],
    )
    return ids
  })

  const view = await overview(t)
  assert.deepEqual(view.kinds, { serp: 63, domainSnapshot: 1, visibility: 2, companyBrief: 1 })
  assert.deepEqual(view.actions, { rename: 1, assign: 1 })
  assert.deepEqual(view.tasks, { created: 4, applied: 1, declined: 0 })
  const all = (await days(t)).days
  const day = all.find((item) => item.date === dayIn(berlin)(time))
  assert.ok(day)
  assert.deepEqual([day.changeCount, day.taskCount], [2, 5])
  assert.deepEqual(day.jobs.map((item) => item.kind).sort(), [
    'companyBrief',
    'domainSnapshot',
    'serp',
    'visibility',
  ])
  const serp = day.jobs.find((item) => item.kind === 'serp')
  assert.ok(serp)
  assert.deepEqual(serp.states, { completed: 62, failed: 1 })
  assert.partialDeepStrictEqual(serp, { count: 63, from: time, to: time + 60, sites: 1, triggers: 3 })
  assert.equal(serp.rows.length, 50)
  assert.equal(
    (await days(t, { full: true, day: day.date })).days[0]?.jobs.find((i) => i.kind === 'serp')?.rows
      .length,
    63,
  )
  // An unanswered query of the last minutes counts as failed, as in the list of orders.
  assert.ok(
    all.some((item) => item.jobs.some((job) => job.states.failed === 1 && job.kind === 'visibility')),
  )

  assert.deepEqual(day.changes.find((item) => item.id === made.gone)?.trigger, {
    by: 'person',
    name: null,
  })
  assert.equal(day.changes.find((item) => item.id === made.site)?.workspaceId, b)
  const subject = (id: string) => day.tasks.find((item) => item.id === id)?.subject
  assert.deepEqual(subject(made.agent), { from: 'agent', title: 'Titel kürzen' })
  assert.deepEqual(subject(made.audit), { from: 'audit', rule: 'title_missing', path: '/rosen' })
  assert.deepEqual(subject(made.search), { from: 'search', criterion: 'clicks', detail: null })
  assert.deepEqual(subject(made.gap), { from: 'data', source: 'market', detail: 'rosen schneiden' })
  assert.doesNotMatch(JSON.stringify([view, all]), /geheim|receipt|epoch|usd|cents/i)

  assert.deepEqual(Object.fromEntries(view.triggers.map((item) => [item.key, item.trigger])), {
    ['person:' + owner.subject]: { by: 'person', name: 'Robin Keller' },
    ['person:' + editor.subject]: { by: 'person', name: 'Jana Wolf' },
    'person:deleted-person': { by: 'person', name: null },
    ['agent:' + agent]: { by: 'agent', agentId: agent, type: 'custom', name: 'Texte für den Garten' },
    'connection:claude': { by: 'connection', client: 'claude', kind: 'api', name: 'Robin Keller' },
    schedule: { by: 'schedule', name: 'Robin Keller' },
  })
  const amount = (value: Awaited<ReturnType<typeof overview>>) =>
    [value.kinds, value.actions, value.tasks]
      .flatMap((part) => Object.values(part))
      .reduce((sum, n) => sum + n, 0)
  let total = 0
  for (const { key } of view.triggers) {
    const part = await overview(t, { by: key })
    total += amount(part)
    // The choices stay complete, else the filter could not be changed.
    assert.equal(part.triggers.length, view.triggers.length)
    const listed = (await days(t, { by: key, full: true })).days
    assert.equal(
      listed.reduce((sum, item) => sum + item.changeCount + item.taskCount + jobCount(item), 0),
      amount(part),
    )
  }
  assert.equal(total, amount(view))
  assert.equal(
    amount(await overview(t, { workspaceId: a })) + amount(await overview(t, { workspaceId: b })),
    total - 1,
  )
  assert.equal(amount(await overview(t, { term: 'ÄRMEL' })), 1)
  assert.equal(amount(await overview(t, { term: 'jana' })), 1)
  assert.equal(amount(await overview(t, { term: 'radhaus' })), 4)
  assert.equal(amount(await overview(t, { term: 'garten', by: 'agent:' + agent })), 1)
  assert.equal(amount(await overview(t, { workspaceId: t.fixture.c })), 0)

  // A disabled area takes its jobs and tasks along.
  await t.admin.query(
    "UPDATE app.organization SET disabled_modules='{keywords,agents,googleSearch,visibility,knowledge}',modules_version=modules_version+1 WHERE id=$1",
    [org],
  )
  const reduced = await overview(t)
  assert.deepEqual([reduced.kinds, reduced.tasks], [{}, { created: 1, applied: 1, declined: 0 }])

  // The new organization of a website sees none of the earlier jobs.
  await past(t.admin, () =>
    t.admin.query('UPDATE app.workspace SET organization_id=$1,customer_id=$2 WHERE id=$3', [
      t.fixture.foreignOrg,
      t.fixture.customerC,
      b,
    ]),
  )
  const other = await overview(t, {}, t.fixture.other, t.fixture.foreignOrg)
  assert.deepEqual([other.kinds.domainSnapshot, other.actions], [undefined, {}])
})

await test('a received website starts with its new organization and names nobody of the old one', async () => {
  await using t = await setup()
  const { b, org, foreignOrg, customerB, customerC, owner, other } = t.fixture
  const now = Date.now()
  const [before, after] = [now - 30 * hour, now - 28 * hour]
  const agent = randomUUID()
  await t.admin.query(
    `INSERT INTO app.agent(id,organization_id,type,role,name,instructions,work_types,pace,state,budget_cents,model_policy,revision,
       created_by,created_at) VALUES($1,$2,'custom','maker','Texte für den Garten','','{}','daily','active',1,'auto',1,$3,1)`,
    [agent, org, 'user:' + owner.subject],
  )
  const place = { workspace: b, epoch: t.epoch }
  const made = await past(t.admin, async () => {
    const old = history(t.admin, {
      ...place,
      organization: org,
      customer: customerB,
      actor: owner.subject,
    })
    await old.query({ start: before, end: before + 5 })
    await old.audit({ start: before, end: before + 5 })
    const tasks = [
      await task(t, before, { by: 'agent:' + agent }),
      await task(t, before, { decided: after }),
    ]
    await t.admin.query(
      'UPDATE data.work_package SET workspace_id=$1,decided_by=CASE WHEN decision IS NOT NULL THEN $2 END WHERE id=ANY($3)',
      [b, other.subject, tasks],
    )
    await t.admin.query('UPDATE app.workspace SET organization_id=$1,customer_id=$2 WHERE id=$3', [
      foreignOrg,
      customerC,
      b,
    ])
    await event(t, before + 1000, {
      organization: foreignOrg,
      action: 'receiveSite',
      subject: b,
      target: 'radhaus.example',
      actor: other.subject,
    })
    return history(t.admin, {
      ...place,
      organization: foreignOrg,
      customer: customerC,
      actor: other.subject,
    }).query({ start: after, end: after + 5 })
  })
  const view = await overview(t, {}, other, foreignOrg)
  assert.deepEqual(
    [view.kinds, view.tasks, view.actions],
    [{ visibility: 1 }, { created: 0, applied: 1, declined: 0 }, { receiveSite: 1 }],
  )
  assert.deepEqual(
    view.triggers.map((item) => item.key),
    ['person:' + other.subject],
  )
  const listed = (await days(t, {}, other, foreignOrg)).days
  assert.deepEqual(
    listed.flatMap((item) => item.jobs.flatMap((group) => group.rows.map((row) => row.id))),
    [made],
  )
  assert.doesNotMatch(JSON.stringify([view, listed]), /Robin Keller|Texte für den Garten/)
})

await test('activity stays with the administrators of the organization', async () => {
  await using t = await setup()
  const { owner, editor, reader, other, org, foreignOrg, apiKey, grant, a } = t.fixture
  await t.admin.query('UPDATE app.membership SET billing=true WHERE organization_id=$1 AND user_id=$2', [
    org,
    reader.subject,
  ])
  const attempts: [Principal, OrganizationId][] = [
    [editor, org],
    [reader, org],
    [other, org],
    [owner, foreignOrg],
    [owner, OrganizationId.parse(randomUUID())],
    [apiKey.identity, org],
    [grant.identity, org],
  ]
  for (const [who, team] of attempts) {
    await assert.rejects(overview(t, {}, who, team), denied)
    await assert.rejects(days(t, { workspaceId: a }, who, team), denied)
  }
  const empty = await overview(t)
  assert.equal(empty.first, null)
  assert.deepEqual(empty.triggers, [])
  assert.deepEqual(await days(t), { organizationId: org, days: [], remaining: 0 })
  await assert.rejects(
    t.app.read(owner, (tx) => tx.execute(`SELECT app.activity_entries('${org}',NULL,0)`)),
    denied,
  )
  for (const name of ['activity_overview', 'activity_days'])
    assert.equal(
      (
        await t.admin.query<{ value: unknown }>(
          `SELECT app.${name}($1,'{"zone":"UTC","period":14}') AS value`,
          [org],
        )
      ).rows[0]?.value,
      null,
    )
  const current = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(current)
  const service = organizationService(t.app, randomBytes(32))
  const request = ActivityOverviewRequest.parse({ zone: berlin, period: 14 })
  const who = { ...owner, expectedAccess: current.accessRevision }
  assert.equal((await service.activityOverview(who, org, request)).days.length, 14)
  await assert.rejects(service.activityOverview({ ...owner, expectedAccess: 'old' }, org, request))
})
