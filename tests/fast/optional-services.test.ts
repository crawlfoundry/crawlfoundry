import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { serviceState, withoutService } from '../../deploy/optional-services.ts'
import { providerTemplates } from '../../deploy/providers.ts'

await test('failed services never attach their credentials to the app or change the next boot', () => {
  const tracking = { id: randomUUID(), state: 'enabled', version: '3.5.1' } as const
  const providers = {
    id: randomUUID(),
    external: true,
    google: true,
    marketLibrary: true,
    suggestions: true,
    direct: 'google-web',
  } as const
  const config = Object.freeze({ tracking, providers })
  const noTerms = withoutService(config, 'suggestions')
  assert.equal(noTerms.tracking, tracking)
  assert.equal(noTerms.providers?.id, providers.id)
  assert.equal(noTerms.providers?.direct, undefined)
  assert.deepEqual(providerTemplates(noTerms.providers), [
    'providers.yaml',
    'market-library.yaml',
    'market-installation.yaml',
  ])
  const noStats = withoutService(config, 'umami')
  assert.equal(noStats.tracking, undefined)
  assert.equal(noStats.providers, providers)
  assert.deepEqual(withoutService(noTerms, 'umami'), withoutService(noStats, 'suggestions'))
  assert.equal(
    withoutService(
      { providers: { id: providers.id, external: false, google: false, suggestions: true } },
      'suggestions',
    ).providers,
    undefined,
  )
  assert.equal(config.providers.suggestions, true)
  assert.equal(config.tracking.state, 'enabled')
})
await test('linked sites survive a failure of both optional purchase and suggestion services', () => {
  const providers = {
    id: randomUUID(),
    external: false,
    google: false,
    linkedUmami: true,
    cloudMetrics: true,
    suggestions: true,
  } as const
  for (const first of ['market', 'suggestions'] as const) {
    const rest = withoutService(
      withoutService({ providers }, first),
      first === 'market' ? 'suggestions' : 'market',
    )
    assert.deepEqual(providerTemplates(rest.providers), ['linked-umami.yaml'])
    assert.equal(rest.providers?.id, providers.id)
  }
})
await test('the status of a stopped container takes precedence over its last heartbeat', () => {
  assert.equal(serviceState({ State: 'exited', Health: 'healthy' }), 'exited')
  assert.equal(serviceState({ State: 'running', Health: 'unhealthy' }), 'unhealthy')
  assert.equal(serviceState({ State: 'running', Health: '' }), 'running')
  assert.equal(serviceState(), 'absent')
})
