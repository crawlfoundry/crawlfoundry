import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { connectionKey } from '@crawlfoundry/core'
import {
  agentKey,
  openProfile,
  providerHub,
  providerKey,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { providerSettings } from '@crawlfoundry/database'
import { agentProfile, mountedAgentKey } from '../../apps/worker/src/agent/index.ts'
import { runImport } from '../../tools/provider-import.ts'
import { setup } from '../setup.ts'

await test('isolated agent keys require explicit rotation, including on rollback', async (t) => {
  const original = process.env.CF_AGENT_KEY_MODE
  t.after(() => {
    if (original === undefined) delete process.env.CF_AGENT_KEY_MODE
    else process.env.CF_AGENT_KEY_MODE = original
  })
  delete process.env.CF_AGENT_KEY_MODE
  await using sys = await setup()
  const { owner } = sys.fixture
  await sys.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const worker = await sys.worker()
  try {
    const signing = randomBytes(32).toString('hex')
    const root = connectionKey(signing, sys.epoch)
    const shared = providerKey(root)
    const first = 'test-shared-model-token'
    const rotated = 'test-isolated-model-token'
    const other = 'test-other-provider-token'
    const settings = { models: ['openai/gpt-5.2'], eurPerUsd: '1', monthlyLimitCents: 0 }
    const legacy = providerHub(sys.app, root)
    const old = providerSettingsService(sys.app, root, legacy, modelProbe)
    const save = (version: number, secret: string) => ({
      kind: 'openrouter',
      settings,
      version,
      secret,
    })
    assert.ok((await old.save(owner, save(0, first))).ok)
    assert.ok(
      (
        await old.save(owner, {
          ...save(0, other),
          kind: 'openai',
          settings: { ...settings, models: ['gpt-6-luna'] },
        })
      ).ok,
    )
    const read = (path = '') => {
      assert.equal(path, '/run/secrets/providers-key')
      return Promise.resolve(shared)
    }
    const prior = agentProfile(worker, await mountedAgentKey(read))
    await prior.refresh()
    assert.equal(prior.profile().ai.openrouter?.apiKey, first)

    process.env.CF_AGENT_KEY_MODE = 'isolated'
    const key = agentKey(root)
    assert.notDeepEqual(key, shared)
    const attempts: string[] = []
    await assert.rejects(
      mountedAgentKey((path = '') => {
        attempts.push(path)
        return Promise.reject(new Error('missing mount'))
      }),
      /missing mount/,
    )
    assert.deepEqual(attempts, ['/run/secrets/agent-key'])
    const isolated = agentProfile(
      worker,
      await mountedAgentKey((path = '') => {
        assert.equal(path, '/run/secrets/agent-key')
        return Promise.resolve(key)
      }),
    )
    const mistaken = agentProfile(worker, shared)
    const current = providerHub(sys.app, root)
    for (const hub of [isolated, mistaken, current]) {
      await hub.refresh()
      assert.equal(hub.profile().ai.openrouter, undefined)
    }
    assert.equal(current.profile().ai.openai?.apiKey, other)
    const service = providerSettingsService(sys.app, root, current, modelProbe)
    assert.ok((await service.save(owner, save(1, rotated))).ok)
    await isolated.refresh()
    await prior.refresh()
    assert.equal(current.profile().ai.openrouter?.apiKey, rotated)
    assert.equal(isolated.profile().ai.openrouter?.apiKey, rotated)
    assert.equal(isolated.profile().ai.openai, undefined)
    assert.equal(prior.profile().ai.openrouter, undefined)
    const rows = await providerSettings.runtime(worker)
    assert.deepEqual(openProfile(rows, key).ai, {})
    assert.equal(openProfile(rows, shared).ai.openrouter, undefined)

    const imported = 'test-import-model-token'
    const result = await runImport(
      'OPENROUTER_API_KEY=' + imported,
      ['--daily-eur', '1', '--monthly-eur', '2', '--replace'],
      () => Promise.resolve({ migrate: sys.urls.migrate, epoch: sys.epoch, signing }),
      modelProbe,
    )
    assert.equal(result.failed, false)
    await isolated.refresh()
    assert.equal(isolated.profile().ai.openrouter?.apiKey, imported)
    process.env.CF_AGENT_KEY_MODE = 'shared'
    assert.ok((await old.save(owner, save(3, first))).ok)
    await isolated.refresh()
    await prior.refresh()
    assert.equal(isolated.profile().ai.openrouter, undefined)
    assert.equal(prior.profile().ai.openrouter?.apiKey, first)
    process.env.CF_AGENT_KEY_MODE = 'isolaetd'
    assert.throws(() => mountedAgentKey(read))
    assert.throws(() => providerHub(sys.app, root))
  } finally {
    await worker.close()
  }
})
