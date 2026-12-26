// Clients get mail in the name of the agency. A program reaches only addresses a person knows, on
// the way out and on the way back, cannot undo a refusal, and stops with its connection.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { digest, reportDelivery, storeDocument } from '@crawlfoundry/core'
import { listScopes, reportDelivery as stored, type Principal } from '@crawlfoundry/database'
import { resolveScope } from '../../packages/core/src/access.ts'
import { sendDue } from '../../packages/core/src/report-delivery.ts'
import { agentServer, origin, type Program } from '../agent.ts'
import { october } from '../capabilities/reports.ts'
import { setup } from '../setup.ts'

const day = 86400000
async function world(use: AsyncDisposableStack) {
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const { a, owner } = t.fixture
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const person = { ...owner, expectedAccess: scope.stamp }
  const decide = (address: string, decision: 'allow' | 'deny') =>
    reportDelivery.decideRecipient(t.app, person, a, { address, decision })
  const waits = (address: string) =>
    reportDelivery
      .recipients(t.app, person, a)
      .then(({ items }) => items.find((entry) => entry.address === address)?.state)
  return { ...t, server, person, decide, waits, program: await server.connect('api') }
}
type World = Awaited<ReturnType<typeof world>>
const path = ({ fixture }: World, rest: string) => `/api/v1/sites/${fixture.a}/${rest}`
const behind = ({ token, channel, address }: Program): Principal => ({
  ...{ kind: channel, digest: digest(token), resource: origin + address, client: '' },
  ...{ area: 'reports', right: 'write' },
})

await test('answers of clients go only to an address a person knows', async () => {
  await using use = new AsyncDisposableStack()
  const t = await world(use)
  const { a } = t.fixture
  const [thief, known, own] = ['fremd@angreifer.example', 'post@kunde.example', 'team@agentur.example']
  const save = (body: object) => t.server.rest(t.program, 'PATCH', path(t, 'report-brand'), body)
  const reply = async () => (await reportDelivery.brand(t.app, t.person, a)).site?.replyTo
  const refused = await save({ agency: 'Agentur', replyTo: thief })
  assert.equal(refused.status, 400, refused.text)
  assert.deepEqual(refused.body.fields, [{ path: 'replyTo', issue: 'a_person_has_to_allow_it' }])
  // Naming it as a recipient is a question and no permission.
  await t.server.rest(t.program, 'POST', path(t, 'report-recipients'), { recipients: [thief, known] })
  assert.equal((await save({ replyTo: thief })).status, 400)
  await t.decide(thief, 'deny')
  assert.equal((await save({ replyTo: thief })).status, 400)
  const { brand } = await reportDelivery.brand(t.app, t.person, a).then((state) => ({
    brand: (state.site ?? state.organization)?.brand ?? october.brand,
  }))
  // Neither does the database take it past the services.
  const past = await t.app.write(behind(t.program), async (tx) => {
    return stored.saveBrand(tx, await resolveScope(tx, a, 'start'), {
      ...{ scope: 'site', version: 0, senderName: null, replyTo: thief, brand: brand ?? null },
    })
  })
  assert.equal(past, 'unknown_reply')
  assert.equal(await reply(), undefined)

  await t.decide(known, 'allow')
  assert.equal((await save({ agency: 'Agentur', replyTo: known })).status, 200)
  assert.equal(await reply(), known)
  // What a person entered stays when a program changes something else.
  const { site } = await reportDelivery.brand(t.app, t.person, a)
  assert.ok(site)
  await reportDelivery.saveBrand(t.app, t.person, a, {
    ...{ scope: 'site', version: site.version, brand: site.brand },
    ...{ senderName: 'Team', replyTo: own },
  })
  assert.equal((await save({ footer: 'Bis bald' })).status, 200)
  assert.equal(await reply(), own)
})

await test('a program does not take away a refusal to ask again', async () => {
  await using use = new AsyncDisposableStack()
  const t = await world(use)
  const address = 'fremd@angreifer.example'
  const propose = () =>
    t.server.rest(t.program, 'POST', path(t, 'report-recipients'), { recipients: [address] })
  const { items } = (await propose()).body.data as { items: { id: string }[] }
  const remove = () =>
    t.server.rest(t.program, 'DELETE', path(t, 'report-recipients/' + String(items[0]?.id)))
  await t.decide(address, 'deny')
  const refused = await remove()
  assert.deepEqual(
    [refused.status, refused.body.fields],
    [400, [{ path: 'recipientId', issue: 'refused_by_a_person' }]],
    refused.text,
  )
  await assert.rejects(
    reportDelivery.decideRecipient(t.app, behind(t.program), t.fixture.a, {
      ...{ address, decision: 'remove' },
    }),
    { code: 'not_found' },
  )
  await propose()
  assert.equal(await t.waits(address), 'denied')
  // Its own proposal it may take back as long as nobody answered.
  await t.decide(address, 'allow')
  assert.equal((await remove()).status, 200)
  assert.equal(await t.waits(address), undefined)
})

await test('a planned mail leaves only while its connection stands', async () => {
  await using use = new AsyncDisposableStack()
  const t = await world(use)
  const { a } = t.fixture
  await t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.example',465,'tls','post@agentur.example',1,1)`)
  const id = DocumentId.parse(randomUUID())
  await storeDocument(t.app, t.person, a, {
    ...{ id, title: 'Monatsbericht', version: null, maximumCents: 0, body: october },
  })
  const address = 'chefin@kunde.example'
  const second = await t.server.connect('api')
  const plan = async (program: Program, note: string) => {
    const at = new Date(Date.now() + day).toISOString()
    const send = async (confirm?: string) => {
      const body = { recipients: [address], note, at, ...(confirm && { confirm }) }
      const reply = await t.server.rest(program, 'POST', path(t, `reports/${id}/deliveries`), body)
      assert.equal(reply.status, 200, reply.text)
      return reply.body.data as { state: string; confirm: string }
    }
    const { confirm } = await send()
    assert.equal((await send(confirm)).state, 'planned')
  }
  await reportDelivery.addRecipients(t.app, t.person, a, [address])
  await plan(t.program, 'Von der beendeten Verbindung')
  await plan(second, 'Von der offenen Verbindung')
  await t.server.end(t.program)
  await t.admin.query('UPDATE app.report_send SET due_at=1')
  const worker = await t.worker()
  try {
    await sendDue(worker)
  } finally {
    await worker.close()
  }
  const { rows } = await t.admin.query<{ note: string; state: string; failure: string | null }>(
    'SELECT note,state,failure FROM app.report_send ORDER BY note',
  )
  assert.deepEqual(rows, [
    { note: 'Von der beendeten Verbindung', state: 'failed', failure: 'access' },
    { note: 'Von der offenen Verbindung', state: 'sent', failure: null },
  ])
})
