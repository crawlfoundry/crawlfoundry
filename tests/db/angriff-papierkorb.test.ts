// The trash names what people and programs deleted. Neither its lists nor its numbers tell a
// connection about an area, a client or an organization it has no right to, and nothing comes
// back through a connection that may not write there.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { digest, trashService } from '@crawlfoundry/core'
import { trash, type Principal } from '@crawlfoundry/database'
import { agentServer, origin, without, type Program } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

const areaOf = (kind: string) => AgentArea.parse(kind.slice(0, kind.indexOf('.')))
const filter = { kinds: null, who: null }

// One thing of every kind in the trash of a website or an organization, named after its place.
async function filled(t: TestSystem, owner: { site: string } | { org: string }, name: string) {
  const site = 'site' in owner ? owner.site : null
  const { rows } = await t.admin.query<{ id: string; kind: string; item: string }>(
    `INSERT INTO app.trash_entry(workspace_id,organization_id,kind,item,label,actor,at,expires_at,epoch)
     SELECT $1::uuid,$2::uuid,k.kind,gen_random_uuid()::text,$3||' '||k.kind,$4,x.at,x.at+2592000000,i.epoch
     FROM app.trash_kind k CROSS JOIN app.installation i
      CROSS JOIN (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint-1000 AS at) x
     WHERE k.level=CASE WHEN $1::uuid IS NULL THEN 'organization' ELSE 'site' END RETURNING id,kind,item`,
    [site, 'org' in owner ? owner.org : null, name, t.fixture.owner.subject],
  )
  return rows
}
const acting = ({ token, channel, address }: Program, area: string, right: string) =>
  ({
    ...{ kind: channel, digest: digest(token), client: '', resource: origin + address },
    ...{ area, right },
  }) as Principal
// What the four ways into the trash of a website or an organization answer, or their refusal.
async function ways(
  t: TestSystem,
  who: Principal,
  home: { site: WorkspaceId } | { org: OrganizationId },
  known: { kind: string; item: string }[],
) {
  const service = trashService(t.app)
  const page = 'site' in home ? service.page(who, home.site) : service.organization.page(who, home.org)
  const { org } = t.fixture
  const refusal = (error: unknown) => ({ refused: (error as { code?: string }).code ?? String(error) })
  // Straight to SQL as well, without the questions the service asks before.
  const raw = <T>(work: Parameters<typeof t.app.read<T>>[1]) => t.app.read(who, work).catch(refusal)
  const place = 'org' in home ? { org: home.org } : null
  return {
    list: await (
      'site' in home
        ? service.list(who, home.site, { limit: 200 })
        : service.organization.list(who, org, { limit: 200 })
    ).catch(refusal),
    steps: await page.steps().catch(refusal),
    rows: await page.entries({ limit: 200 }).catch(refusal),
    named: await Promise.all(
      known.map(({ kind, item }) =>
        ('site' in home
          ? service.named(who, home.site, { kind, items: [item] })
          : service.organization.named(who, home.org, { kind, items: [item] })
        ).catch(refusal),
      ),
    ),
    ...(place && {
      rawList: await raw((tx) => trash.list(tx, place, filter, null, 201)),
      rawSteps: await raw((tx) => trash.steps(tx, place, filter, null, 51, 20)),
      rawCounts: await raw((tx) => trash.counts(tx, place)),
    }),
  }
}

await test('no way into the trash passes the areas of a connection', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, foreignOrg, customerB } = t.fixture
  const mine = await filled(t, { site: a }, 'Hier')
  await filled(t, { site: b }, 'Andere-Website')
  const team = await filled(t, { org }, 'Organisation')
  await filled(t, { org: foreignOrg }, 'Fremde-Organisation')
  const areas = [...new Set([...mine, ...team].map(({ kind }) => areaOf(kind)))]
  assert.ok(areas.length > 8, areas.join())

  for (const area of areas)
    await suite.test(`without ${area}`, async () => {
      const program = await server.connect('api', { rights: without(area, 'read') })
      const inside = mine.filter(({ kind }) => areaOf(kind) !== area)
      // The pages of a website ask for every area at once, others for the one they work in.
      for (const acts of ['any', ...areas.filter((entry) => entry !== area).slice(0, 1)]) {
        const seen = await ways(t, acting(program, acts, 'read'), { site: a }, mine)
        assert.ok(!('refused' in seen.steps), JSON.stringify(seen.steps))
        if (acts === 'any') assert.equal(seen.steps.counts.total, inside.length)
        assert.ok(!seen.steps.counts.areas.some((entry) => entry.area === area))
        const text = JSON.stringify(seen)
        if (acts === 'any') assert.match(text, /Hier /)
        assert.doesNotMatch(text, new RegExp(`(?:Hier|Organisation) ${area}\\.|Andere|Fremde`))
      }
      const answers = [
        await server.rest(program, 'GET', `/api/v1/sites/${a}/trash?limit=200`),
        await server.rest(program, 'GET', `/api/v1/sites/${a}/trash?of=organization&limit=200`),
        await server.rest(program, 'GET', `/api/v1/sites/${a}/trash/summary`),
      ]
      assert.equal(answers[0]!.status, 200, answers[0]!.text)
      assert.doesNotMatch(
        answers.map(({ text }) => text).join('\n'),
        new RegExp(`(?:Hier|Organisation) ${area}\\.|Andere|Fremde|"area":"${area}"`),
      )
      // Neither by the name of the thing nor by the ID of the entry.
      const closed = [...mine, ...team].filter((entry) => areaOf(entry.kind) === area)
      for (const { kind, item, id } of closed) {
        const back = await server.rest(program, 'POST', `/api/v1/sites/${a}/trash/restore`, {
          ...{ kind, ids: [item] },
        })
        assert.doesNotMatch(back.text, /"result":"restored"/, kind)
        const home = trashService(t.app)
        for (const right of ['write', 'delete']) {
          const [other = 'sites'] = areas.filter((entry) => entry !== area)
          const who = acting(program, other, right)
          await assert.rejects(home.restore(who, a, { ids: [id] }))
          await assert.rejects(home.organization.restore(who, org, { ids: [id] }))
        }
      }
    })

  await suite.test('a connection that only reads brings nothing back', async () => {
    const program = await server.connect('api', { rights: presetRights('view') })
    for (const { kind, item, id } of mine) {
      const back = await server.rest(program, 'POST', `/api/v1/sites/${a}/trash/restore`, {
        ...{ kind, ids: [item] },
      })
      assert.ok(back.status === 403 || /"result":"failed"/.test(back.text), kind + back.text)
      const who = acting(program, areaOf(kind), 'write')
      await assert.rejects(trashService(t.app).restore(who, a, { ids: [id] }))
    }
  })

  await suite.test('deleting and bringing back need their own right, also in SQL', async () => {
    const program = await server.connect('api')
    const service = trashService(t.app)
    const answer = (work: Promise<unknown>) =>
      work.then(
        () => 'reached',
        (error: { code?: string }) => (error.code === 'forbidden' ? 'forbidden' : 'reached'),
      )
    for (const { kind, id } of mine) {
      const area = areaOf(kind)
      const put = (right: string) =>
        answer(service.put(acting(program, area, right), a, { kind, items: [randomUUID()] }))
      const back = (right: string) =>
        answer(service.restore(acting(program, area, right), a, { ids: [id] }))
      const seen = [await put('read'), await put('write'), await put('delete')]
      assert.deepEqual(seen, ['forbidden', 'forbidden', 'reached'], kind)
      assert.deepEqual([await back('read'), await back('delete')], ['forbidden', 'forbidden'], kind)
    }
  })

  await suite.test('another client and another organization stay unknown', async () => {
    const program = await server.connect('api', { sites: [b], customer: customerB })
    for (const area of ['any', ...areas]) {
      const who = acting(program, area, 'read')
      const foreign = await ways(t, who, { site: a }, mine)
      assert.doesNotMatch(JSON.stringify(foreign), /Hier|Organisation|Fremde/)
      // A number would tell something too.
      assert.ok('refused' in foreign.steps, JSON.stringify(foreign.steps))
      for (const home of [org, foreignOrg] as OrganizationId[]) {
        const seen = await ways(t, who, { org: home }, team)
        // Report templates serve every client.
        assert.doesNotMatch(
          JSON.stringify(seen).replaceAll('Organisation reports.template', ''),
          /Hier|Organisation|Andere|Fremde/,
        )
        const { rawCounts: counts } = seen
        const areasSeen = counts && !('refused' in counts) ? counts.areas.map((entry) => entry.area) : []
        assert.ok(
          areasSeen.every((entry) => home === org && entry === 'reports'),
          areasSeen.join(),
        )
      }
    }
    for (const { id } of [...mine, ...team])
      for (const right of ['write', 'delete']) {
        const who = acting(program, 'keywords', right)
        await assert.rejects(trashService(t.app).restore(who, a, { ids: [id] }))
        await assert.rejects(trashService(t.app).organization.restore(who, org, { ids: [id] }))
      }
    const { rows } = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.trash_entry WHERE id=ANY($1)',
      [[...mine, ...team].map(({ id }) => id)],
    )
    assert.equal(rows[0]?.n, mine.length + team.length)
  })
})

await test('names in the trash stay with those they concern', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, customerB, owner, other } = t.fixture
  const first = await server.connect('api')
  const second = await server.connect('api', { sites: [b], customer: customerB })
  await t.admin.query(`UPDATE app.access_grant SET label='Codex für Kunde A' WHERE id=$1`, [
    first.connection.id,
  ])

  await suite.test('a connection does not learn the name of one for another client', async () => {
    const made = await server.rest(first, 'POST', `/api/v1/sites/${a}/report-templates`, {
      ...{ name: 'Monatlich', intro: 'Hallo.' },
    })
    const { id } = made.body.data as { id: string }
    const gone = await server.rest(
      first,
      'DELETE',
      `/api/v1/organizations/${org}/report-templates/${id}`,
    )
    assert.equal(gone.status, 200, gone.text)
    const list = (program: Program, site: string) =>
      server.rest(program, 'GET', `/api/v1/sites/${site}/trash?of=organization`)
    assert.match((await list(first, a)).text, /Codex für Kunde A/)
    const foreign = await list(second, b)
    assert.match(foreign.text, /Monatlich/)
    assert.doesNotMatch(foreign.text, /Kunde A/)
    // People of the organization know both.
    const people = await trashService(t.app).organization.page(owner, org).steps()
    assert.match(JSON.stringify(people), /Codex für Kunde A/)
  })

  await suite.test('a website that moved leaves the names of its former team behind', async () => {
    await t.admin.query(`UPDATE auth."user" SET name='Jana von Früher' WHERE id=$1`, [other.subject])
    await t.admin.query(
      `INSERT INTO app.trash_entry(workspace_id,kind,item,label,actor,at,expires_at,epoch)
       SELECT $1,'keywords.list','1','Alte Liste',$2,1,9e12::bigint,i.epoch FROM app.installation i`,
      [a, other.subject],
    )
    const page = trashService(t.app).page(owner, a)
    const seen = JSON.stringify([await page.steps(), await page.entries()])
    assert.match(seen, /Alte Liste/)
    assert.doesNotMatch(seen, /Jana/)
  })
})
