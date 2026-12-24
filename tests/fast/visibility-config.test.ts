import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { productionProviders } from '../../apps/server/src/production-providers.ts'
import { AiSettings } from '@crawlfoundry/contracts/provider-settings'
import {
  installationVisibility,
  type InstallationProfile,
} from '../../packages/core/src/provider-settings.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility-providers.ts'
import {
  defaultAgentModel,
  platformAvailability,
} from '../../packages/core/src/providers/agent-models.ts'
import { fanoutModels } from '../../packages/core/src/keyword-discovery-fanout.ts'

await test('text-only visibility requires explicit opt-in and does not change agent or discovery tools', () => {
  const account = { grantId: randomUUID(), version: 1, apiKey: 'local-only-test-key', agentReady: true }
  const entry = (model: string) => ({
    ...account,
    settings: AiSettings.parse({
      models: [model],
      eurPerUsd: '1',
      monthlyLimitCents: 10000,
    }),
  })
  const profile: InstallationProfile = {
    ai: {
      perplexity: entry('perplexity/hydra-1-flash'),
      gemini: entry('gemini-3.8-flash'),
      openrouter: entry(defaultAgentModel),
    },
  }
  const agents = platformAvailability(profile.ai.openrouter)
  const discovery = fanoutModels(profile)
  assert.ok(agents.some((m) => m.available) && discovery.length)
  const registry = createVisibilityRegistry()
  registry.configure(installationVisibility(profile))
  const direct = () =>
    registry.offersForScope().filter((o) => o.provider !== 'openrouter' && o.via !== 'openrouter')
  assert.deepEqual(direct(), [])
  for (const provider of Object.values(profile.ai)) provider.settings.webSearch = false
  registry.configure(installationVisibility(profile))
  assert.deepEqual(
    direct().map((o) => [o.provider, o.webSearch, o.unitFeeUsd]),
    // Perplexity and Claude answer through OpenRouter only.
    [['gemini', false, null]],
  )
  assert.deepEqual(platformAvailability(profile.ai.openrouter), agents)
  assert.deepEqual(fanoutModels(profile), discovery)
  assert.equal(
    AiSettings.safeParse({ ...profile.ai.gemini!.settings, webSearch: 'false' }).success,
    false,
  )
})

await test('local model configuration requires explicit opt-in and accepts neither a remote host nor a key', async () => {
  const origin = 'https://installation.example'
  const epoch = randomUUID()
  const config = { local: true, model: 'local-qa:1', port: 11434, maximumCents: 0 }
  const parse = (value: unknown) =>
    productionProviders(origin, epoch, { CF_VISIBILITY_LOCAL: JSON.stringify(value) })
  assert.deepEqual(await productionProviders(origin, epoch, {}), {})
  assert.deepEqual(await parse(config), { visibility: config })
  for (const patch of [
    { local: false },
    { maximumCents: 1 },
    { url: 'https://other.example' },
    { key: 'dummy' },
    { port: 443 },
  ])
    await assert.rejects(parse({ ...config, ...patch }), /Invalid or missing provider configuration/u)
})
