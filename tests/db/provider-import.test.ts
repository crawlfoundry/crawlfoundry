// The provider import of the installation command line and the OpenRouter
// schema change on a real RLS database. No value may reach the output.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { connectionKey, policy } from '@crawlfoundry/core'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { ImportError, runImport } from '../../tools/provider-import.ts'
import { setup } from '../setup.ts'

// Distinct test suffixes cannot coincide with digits of a validity timestamp.
const values = {
  DATAFORSEO_LOGIN: 'api@studio.example',
  DATAFORSEO_PASSWORD: 'dfs-password-import-XqZ1',
  OPENAI_API_KEY: 'sk-proj-import-openai-00000XqZ2',
  OPENROUTER_API_KEY: 'sk-or-v1-import-openrouter-000XqZ3',
  GOOGLE_GENERATIVE_AI_API_KEY: 'AIzaImportGemini00000000XqZ4',
  ANTHROPIC_API_KEY: 'sk-ant-import-anthropic-0000XqZ5',
  PERPLEXITY_API_KEY: 'pplx-import-perplexity-0000XqZ6',
}
const input = [
  '# copied from an .env file',
  ...Object.entries(values).map(([name, value]) => 'export ' + name + '="' + value + '"'),
  'UNRELATED_TOKEN=keep-out-of-the-run-xq7z',
].join('\n')
// The API login is stored in clear like an SMTP user name.
const secrets = [
  ...Object.entries(values)
    .filter(([name]) => name !== 'DATAFORSEO_LOGIN')
    .map(([, value]) => value),
  'keep-out-of-the-run-xq7z',
]
function clean(text: string) {
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false)
    assert.equal(text.includes(secret.slice(-4)), false)
  }
}

await test('the import stores every recognized account once, sealed and without printing a value', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const signing = randomBytes(32).toString('hex')
  const target = () => Promise.resolve({ migrate: t.urls.migrate, epoch: t.epoch, signing })
  const limits = ['--daily-eur', '10', '--monthly-eur', '50', '--areas', 'all']

  const first = await runImport(input, limits, target)
  assert.equal(first.failed, false)
  clean(first.lines.join('\n'))
  assert.deepEqual(first.lines.toSorted(), [
    'Anthropic: stored · monthly limit 50.00 EUR',
    'DataForSEO: stored · daily limit 10.00 EUR · monthly limit 50.00 EUR',
    'Google Gemini: stored · monthly limit 50.00 EUR',
    'OpenAI: stored · monthly limit 50.00 EUR',
    'OpenRouter: stored · monthly limit 50.00 EUR',
    'Perplexity: stored · monthly limit 50.00 EUR',
  ])

  // The application opens exactly what the operator view would have stored.
  const key = connectionKey(signing, t.epoch)
  const hub = providerHub(t.app, key)
  await hub.refresh()
  const profile = hub.profile()
  assert.equal(profile.dataforseo?.password, values.DATAFORSEO_PASSWORD)
  assert.equal(profile.dataforseo?.settings.dailyLimitCents, 1000)
  assert.equal(profile.dataforseo?.settings.aiSearch, true)
  assert.equal(profile.ai.openrouter?.apiKey, values.OPENROUTER_API_KEY)
  assert.deepEqual(profile.ai.openrouter?.settings.models, ['openai/gpt-6-luna'])
  assert.equal(profile.ai.gemini?.apiKey, values.GOOGLE_GENERATIVE_AI_API_KEY)
  const view = await providerSettingsService(t.app, key, hub).view(owner)
  assert.equal(view.items.length, 6)
  assert.ok(view.items.every((item) => item.secretSet && item.version === 1))
  clean(JSON.stringify(view).replace(/"hint":"[^"]*"/gu, ''))
  const stored = await t.admin.query<{ sealed: string; settings: unknown }>(
    'SELECT sealed,settings FROM app.provider_setting',
  )
  clean(JSON.stringify(stored.rows))

  // An existing account stays unless the operator asks to replace it.
  const again = await runImport(input, limits, target)
  assert.equal(again.failed, false)
  assert.ok(again.lines.every((line) => line.endsWith('already set, kept (use --replace)')))
  const refused = await runImport(
    'OPENAI_API_KEY=sk-proj-import-openai-000000009',
    ['--daily-eur', '1', '--monthly-eur', '2', '--replace'],
    target,
    () => Promise.reject(new Error('offline')),
  )
  assert.deepEqual(refused.lines, ['OpenAI: check failed, existing access kept'])
  await hub.refresh()
  assert.equal(hub.profile().ai.openai?.apiKey, values.OPENAI_API_KEY)
  const replaced = await runImport(
    'OPENAI_API_KEY=sk-proj-import-openai-000000009',
    ['--daily-eur', '1', '--monthly-eur', '2', '--replace'],
    target,
    () => Promise.resolve('{"data":[{"id":"gpt-6-luna"}]}'),
  )
  assert.deepEqual(replaced.lines, ['OpenAI: stored · monthly limit 2.00 EUR'])
  await hub.refresh()
  assert.equal(hub.profile().ai.openai?.apiKey, 'sk-proj-import-openai-000000009')
  assert.equal(hub.profile().ai.openai?.version, 2)
  // A key whose limit is used up is right all the same. It takes over and says so.
  const drained = await runImport(
    'OPENROUTER_API_KEY=sk-or-v1-import-openrouter-0000009',
    ['--daily-eur', '1', '--monthly-eur', '2', '--replace'],
    target,
    () => Promise.resolve('{"data":{"limit":5,"limit_remaining":0}}'),
  )
  assert.deepEqual(drained.lines, ['OpenRouter: stored · monthly limit 2.00 EUR'])
  const { rows: answers } = await t.admin.query(
    "SELECT test_outcome,setup_result FROM app.provider_setting WHERE kind='openrouter'",
  )
  const known = { test_outcome: 'unavailable', setup_result: 'key_limit' }
  assert.deepEqual(answers, [known])
  // The same key with a lower limit is stored without asking, and what is known about it stays.
  const lowered = await runImport(
    'OPENROUTER_API_KEY=sk-or-v1-import-openrouter-0000009',
    ['--daily-eur', '1', '--monthly-eur', '1', '--replace'],
    target,
    () => assert.fail('Unexpected request'),
  )
  assert.deepEqual(lowered.lines, ['OpenRouter: stored · monthly limit 1.00 EUR'])
  const { rows: kept } = await t.admin.query(
    "SELECT test_outcome,setup_result FROM app.provider_setting WHERE kind='openrouter'",
  )
  assert.deepEqual(kept, [known])

  // A value of the wrong form is refused without naming it.
  const wrong = await runImport(
    'ANTHROPIC_API_KEY=short',
    ['--daily-eur', '1', '--monthly-eur', '2', '--replace'],
    target,
  )
  assert.equal(wrong.failed, true)
  assert.deepEqual(wrong.lines, ['Anthropic: not stored, a value has the wrong form'])

  // Only the migration role may import. The application role is refused.
  await assert.rejects(
    t.app.entry((tx) =>
      tx.execute("SELECT app.import_provider_setting('openai',2,'{}'::jsonb,'x',NULL)"),
    ),
  )
})

await test('missing limits, a missing installation and a closed database never echo a value', async () => {
  const unreachable = () =>
    Promise.resolve({
      migrate: 'postgresql://cf_migrate:' + 'f'.repeat(64) + '@127.0.0.1:9/none',
      epoch: crypto.randomUUID(),
      signing: 'a'.repeat(64),
    })
  const failures = [
    () => runImport(input, ['--monthly-eur', '50', '--areas', 'all'], unreachable),
    () => runImport(input, ['--daily-eur', '10', '--monthly-eur', '50'], unreachable),
    () =>
      runImport('DATAFORSEO_LOGIN=only-login', ['--daily-eur', '1', '--monthly-eur', '1'], unreachable),
    () => runImport('NOTHING=here', ['--daily-eur', '1', '--monthly-eur', '1'], unreachable),
    () => runImport(input, ['--daily-eur', '10', '--monthly-eur', '50', '--areas', 'all'], unreachable),
    () =>
      runImport(input, ['--daily-eur', '10', '--monthly-eur', '50', '--areas', 'all'], () =>
        Promise.reject(new Error(values.OPENAI_API_KEY)),
      ),
  ]
  for (const failure of failures) {
    const error = await failure().then(
      () => assert.fail('The import must fail'),
      (reason: unknown) => reason,
    )
    assert.ok(error instanceof ImportError)
    clean(error.message + String(error.stack) + JSON.stringify(error))
    assert.equal(error.cause, undefined)
  }
})

await test('the OpenRouter schema change keeps existing settings and usage', async () => {
  await using pg = await sharedPostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('app.import_provider_setting'))
    assert.ok(cut > 0)
    const apply = async (items: typeof pending) => {
      await db.query('BEGIN')
      for (const { id, source, digest } of items) {
        await db.query(source)
        await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
      }
      await db.query('COMMIT')
    }
    await apply(pending.slice(0, cut))
    const now = Date.now()
    await db.query(
      `INSERT INTO app.provider_setting(kind,settings,sealed,hint,version,updated_at)
       VALUES('openai',$1,'sealed','abcd',3,$2)`,
      [JSON.stringify({ models: ['gpt-6-luna'], eurPerUsd: '0.92', monthlyLimitCents: 900 }), now],
    )
    await db.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       VALUES(gen_random_uuid(),'openai',5,2,$1,$1)`,
      [now],
    )
    // OpenRouter does not exist before the change.
    await assert.rejects(
      db.query(
        `INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at) VALUES('openrouter','{}','s',1,$1)`,
        [now],
      ),
    )
    await apply(pending.slice(cut))
    assert.equal((await validateHistory(db)).pending.length, 0)
    const kept = await db.query('SELECT kind,version,hint FROM app.provider_setting')
    assert.deepEqual(kept.rows, [{ kind: 'openai', version: 3, hint: 'abcd' }])
    assert.equal((await db.query("SELECT FROM app.provider_usage WHERE kind='openai'")).rowCount, 1)
    await db.query(
      `INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at) VALUES('openrouter','{}','s',1,$1)`,
      [now],
    )
    // The import function refuses a missing secret even for the migration role.
    await assert.rejects(
      db.query("SELECT app.import_provider_setting('gemini',0,'{}'::jsonb,NULL,NULL)"),
    )
  } finally {
    await db.end()
  }
})
