import { ProviderResult } from '@crawlfoundry/contracts/provider-settings'
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { policy } from '@crawlfoundry/core'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { agentModels, openDatabase } from '@crawlfoundry/database'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { siteGateway } from '@crawlfoundry/worker/gateway'
import { startWorker } from '../../tools/local-worker.ts'
import { product } from './product.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
const offer = 'Baut Gartenmöbel aus Holz in Innsbruck.'

// As delivered: the server has no way to the fetch service. Only the worker, a
// process of its own, reaches its socket. DNS, the website and the model are played.
await test('an address is read by the worker when the server has no fetch service', async () => {
  const asked: { url: string; body: string }[] = []
  await using p = await product({
    externalSend: ({ url, body = '' }) => {
      if (url.startsWith('https://openrouter.ai/api/v1/') && !body) return modelProbe({ url })
      asked.push({ url, body })
      const call = { name: 'describe_company', arguments: JSON.stringify({ enough: true, offer }) }
      const message = { content: null, tool_calls: [{ id: '1', function: call }] }
      const usage = { prompt_tokens: 900, completion_tokens: 90, cost: 0.002 }
      return Promise.resolve(JSON.stringify({ id: 'gen-local', choices: [{ message }], usage }))
    },
  })
  const { site, page, click, visible, screens } = p
  const { a, owner } = site.fixture
  const main = page.getByRole('main')
  const setup = site.origin + '/#/action?site=' + a + '&action=einrichtung'
  await using handles = new AsyncDisposableStack()

  // The installation has its own account and a model list.
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { identity } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
    data: {
      kind: 'openrouter',
      version: 0,
      secret: 'local-synthetic-key',
      settings: { models: ['openai/gpt-5.2'], eurPerUsd: '1', monthlyLimitCents: 10_000 },
    },
  })
  assert.equal(saved.status(), 200)
  const result = ProviderResult.parse(await saved.json())
  assert.ok(result.ok)
  assert.equal(result.settings.items.find((item) => item.kind === 'openrouter')?.testOutcome, 'ok')
  const db = await openDatabase({
    url: site.urls.worker,
    role: 'worker',
    epoch: site.epoch,
    policy,
  })
  handles.defer(() => db.close())
  const { catalog } = buildCatalog(data, [], null, Date.now())!
  assert.equal(await db.process((tx) => agentModels.save(tx, catalog, null)), true)

  // Without that worker the choice has no address.
  const confirm = () => main.locator('.ac-steps-bar').getByRole('button', { name: 'Bestätigen' }).click()
  await page.goto(setup)
  await confirm()
  await main.getByRole('button', { name: 'Unterlage', exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: 'Website', exact: true }).count(), 0)

  const contacted: string[] = []
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cf-' + randomUUID()
      : join(tmpdir(), 'cf-' + randomUUID() + '.sock')
  const open = '93.184.216.10'
  const bridge = await serveBridge(
    socket,
    siteGateway(
      { contact: 'crawler@operator.auditfixture', own: ['93.184.216.12'] },
      {
        isolated: () => undefined,
        resolve: (host) => Promise.resolve(host.includes('intern.') ? ['10.0.0.5'] : [open]),
        send: (url, address, robots) => {
          contacted.push(address + ' ' + url.href)
          if (robots) return Promise.resolve({ status: 404, body: '' })
          const words = 'Seit 1998 bauen wir Gartenmöbel in Innsbruck. '.repeat(8)
          return Promise.resolve({ status: 200, body: `<title>Über uns</title><p>${words}</p>` })
        },
      },
    ),
  )
  handles.defer(async () => {
    const closed = once(bridge, 'close')
    bridge.close()
    await closed
  })
  handles.defer(await startWorker(site.urls.worker, site.epoch, undefined, undefined, undefined, socket))
  await page.reload()
  await confirm()
  const address = main.getByLabel('Adresse einer Seite über deine Firma')
  await address.waitFor()

  // A name that leads into the network is never contacted and costs nothing.
  await address.fill('intern.auditfixture')
  await click('Infos holen')
  await main
    .getByText('Die Seite lässt sich nicht lesen. Prüfe die Adresse.')
    .waitFor({ timeout: 30_000 })
  assert.deepEqual([contacted.length, asked.length], [0, 0])

  await address.fill('garten.auditfixture/ueber-uns')
  await click('Infos holen')
  const field = main.getByLabel('Zusammenfassung deiner Website')
  await field.waitFor({ timeout: 30_000 })
  assert.equal(await field.inputValue(), offer)
  await visible('Bezahlt: 0,01 €')
  assert.equal(contacted.at(-1), open + ' https://garten.auditfixture/ueber-uns')
  assert.equal(asked.length, 1)
  assert.match(asked[0]!.body, /Seit 1998 bauen wir/u)
  await screens('company-page')
  p.clean()
})
