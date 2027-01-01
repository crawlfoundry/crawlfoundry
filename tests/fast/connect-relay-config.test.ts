import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspect } from 'node:util'
import { relayConfig, RelaySettingsError } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplyMail } from '../../packages/core/src/operator-notice.ts'

const settings = {
  cloud: 'https://app.crawlfoundry.com',
  key: exportKey(identity().privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: { apiKey: 'simulated-simulated' },
}

await test('settings: errors name the field, never the value', () => {
  assert.throws(
    () => relayConfig({ ...settings, dataforseo: { login: 'secret', password: '' } }),
    (error: unknown) => {
      assert.ok(error instanceof RelaySettingsError)
      assert.equal(error.message, 'Invalid relay settings')
      assert.deepEqual(error.fields, ['dataforseo.password'])
      assert.doesNotMatch(inspect(error), /secret/)
      return true
    },
  )
  assert.throws(() => relayConfig({ ...settings, cloud: 'http://app.example.com' }))
  assert.throws(() => relayConfig({ ...settings, extra: 1 }), { fields: ['file'] })
})

await test('the mail about the purchase limit names amount, effect and way out', () => {
  const month = Date.UTC(2026, 11, 1),
    near = supplyMail({ percent: 80, used: 41050, limit: 50000, month })
  assert.match(near.subject, /82 %/)
  assert.match(near.text, /410,50\s€ von 500,00\s€[^]*2027-01-01[^]*€410\.50 of €500\.00/)
  assert.match(
    supplyMail({ percent: 100, used: 49900, limit: 50000, month }).text,
    /abgelehnt[^]*refused/,
  )
  const missing = supplyMail({ percent: 0, used: 0, limit: 0, month })
  assert.match(missing.subject, /missing/)
  assert.match(missing.text, /keine Einkaufsgrenze[^]*limit-connect[^]*no purchase limit/)
})
