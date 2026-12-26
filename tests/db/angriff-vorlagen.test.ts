// Report templates serve every client of the organization. A connection of another client reads
// and uses them, but changes, deletes and restores only what it wrote itself.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TemplateId } from '@crawlfoundry/contracts/shared-reports'
import { reportTemplates, trashService } from '@crawlfoundry/core'
import { listScopes } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'

await test('a template belongs to the connection that wrote it until a person takes it over', async (suite) => {
  await using t = await setup()
  const { a, b, org, customerB, owner } = t.fixture
  await using server = await agentServer(t)
  const first = await server.connect('api')
  const second = await server.connect('api', { sites: [b], customer: customerB })
  const here = `/api/v1/organizations/${org}/report-templates`
  const status = async (...ask: Parameters<typeof server.rest>) => (await server.rest(...ask)).status
  async function write(name: string) {
    const made = await server.rest(first, 'POST', `/api/v1/sites/${a}/report-templates`, {
      ...{ name, intro: 'Einleitung für Kunde A.' },
    })
    assert.equal(made.status, 200, made.text)
    const { id, version, mine } = made.body.data as { id: string; version: number; mine: boolean }
    assert.equal(mine, true)
    return { id, version, path: `${here}/${id}` }
  }
  const trash = trashService(t.app).organization
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const person = { ...owner, expectedAccess: scope.stamp }
  const kind = 'reports.template' as const

  await suite.test('another connection reads and uses it, nothing more', async () => {
    const { path, version, id } = await write('Kunde A')
    const read = await server.rest(second, 'GET', path)
    assert.partialDeepStrictEqual(read.body.data, { mine: false, intro: 'Einleitung für Kunde A.' })
    const change = { version, intro: 'Fremder Text.' }
    assert.deepEqual(
      [
        await status(second, 'PATCH', path, change),
        await status(second, 'PATCH', `/api/v1/sites/${b}/report-templates/${id}`, change),
        await status(second, 'DELETE', path),
      ],
      [403, 403, 403],
    )
    assert.equal(await status(first, 'DELETE', path), 200)
    assert.equal(await status(second, 'POST', `${path}/restore`, {}), 403)
    assert.equal(await status(first, 'POST', `${path}/restore`, {}), 200)
    const after = await server.rest(first, 'GET', path)
    assert.partialDeepStrictEqual(after.body.data, {
      mine: true,
      version,
      intro: 'Einleitung für Kunde A.',
    })
    assert.equal(await status(first, 'PATCH', path, { version, name: 'Neuer Name' }), 200)
  })
  await suite.test('a change by a person ends the binding', async () => {
    const { path, id, version } = await write('Von Hand')
    const { items } = await reportTemplates.templates(t.app, person, org)
    const found = items.find((item) => item.id === id) ?? assert.fail()
    await reportTemplates.saveTemplate(t.app, person, org, {
      ...{ id: TemplateId.parse(id), version, name: 'Von Hand geändert', settings: found.settings },
    })
    for (const program of [first, second]) {
      assert.partialDeepStrictEqual((await server.rest(program, 'GET', path)).body.data, { mine: false })
      assert.equal(await status(program, 'PATCH', path, { version: version + 1, name: 'Zurück' }), 403)
      assert.equal(await status(program, 'DELETE', path), 403)
    }
  })
  await suite.test('so does deleting or restoring it', async () => {
    const gone = await write('Weg')
    await trash.put(person, org, { kind, items: [gone.id] })
    assert.equal(await status(first, 'POST', `${gone.path}/restore`, {}), 403)
    const back = await write('Wieder da')
    assert.equal(await status(first, 'DELETE', back.path), 200)
    const { items } = await trash.list(person, org, { kinds: [kind] })
    const entry = items.find(({ item }) => item === back.id) ?? assert.fail()
    await trash.restore(person, org, { ids: [entry.id] })
    assert.equal(await status(first, 'DELETE', back.path), 403)
  })
  await suite.test('a new connection of the same person does not inherit it', async () => {
    const { path, version } = await write('Alte Verbindung')
    const next = await server.connect('api')
    assert.equal(await status(next, 'PATCH', path, { version, name: 'Neu' }), 403)
  })
})
