import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { connectionKey } from '@crawlfoundry/core'
import { mailKey } from '@crawlfoundry/core/mail'
import { paymentKey, paymentService, polarSimulator } from '@crawlfoundry/core/payments'
import { ProviderResponse, type Transport } from '@crawlfoundry/core/providers'
import { payments } from '@crawlfoundry/database'
import { ImportError } from '../../tools/provider-import.ts'
import { runPaymentImport } from '../../tools/payment-import.ts'
import { setup } from '../setup.ts'

await test('the Polar token and its webhook secret move in sealed, without printing a value or changing Polar', async () => {
  await using t = await setup()
  const sim = polarSimulator()
  const signing = randomBytes(32).toString('hex')
  const target = () => Promise.resolve({ migrate: t.urls.migrate, epoch: t.epoch, signing })
  const input = `# from an .env file\nPOLAR_ACCESS_TOKEN="${sim.key}"\nPOLAR_WEBHOOK_SECRET=${sim.hookSecret}\nOTHER=stays-out`
  const verbs = new Set<string>()
  let refused = ''
  const send: Transport = (request) => {
    verbs.add(request.method ?? (request.body ? 'POST' : 'GET'))
    if (refused && request.url.includes(refused)) return Promise.reject(new ProviderResponse(403))
    return sim.send(request)
  }
  const run = (text: string, ...args: string[]) =>
    runPaymentImport(text, ['--sandbox', ...args], target, send)

  refused = '/disputes/'
  const first = await run(input)
  assert.deepEqual([first.failed, first.lines[1]], [true, 'Missing rights: disputes:read'])
  refused = ''
  assert.match((await run(input)).lines[0]!, /already set/)
  const { lines, failed } = await run(input, '--replace')
  assert.deepEqual([failed, lines[0]], [false, 'Polar: stored, switched off'])
  assert.deepEqual([...verbs], ['GET'])

  const { rows } = await t.admin.query<Record<string, unknown>>('SELECT * FROM billing.payment_account')
  assert.deepEqual([rows.length, rows[0]?.enabled, rows[0]?.version], [1, false, 2])
  const shown = lines.join('\n') + JSON.stringify(rows)
  for (const secret of [sim.key, sim.hookSecret, 'stays-out'])
    assert.equal(shown.includes(secret), false)

  // The application opens both as if they had been entered in the admin area.
  const key = paymentKey(mailKey(connectionKey(signing, t.epoch)))
  const service = paymentService(t.app, {
    origin: 'https://seo.example',
    key,
    providers: sim.providers(),
  })
  const data = { id: crypto.randomUUID(), checkout_id: crypto.randomUUID() }
  const { headers, body } = sim.message(sim.hookSecret, 'order.paid', data)
  assert.equal(await service.receive(String(rows[0]?.hook), new Headers(headers), body), 'stored')
  assert.equal((await payments.runtime(t.app)).length, 1)

  await assert.rejects(run('POLAR_ACCESS_TOKEN=short'), ImportError)
  await assert.rejects(run('NOTHING=here'), ImportError)
  const wrong = await run(input.replace(sim.key, 'polar_oat_' + 'x'.repeat(24)), '--replace').catch(
    (error: unknown) => error,
  )
  assert.ok(wrong instanceof ImportError && !wrong.message.includes('polar_oat_'))
})
