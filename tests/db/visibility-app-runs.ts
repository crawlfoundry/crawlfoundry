// Runs with questions to the apps on the operator's account, with a simulated supplier.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityAction, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { storeDocument, visibilityService } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { processVisibilityApps } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import { installationAccount } from '../../packages/core/src/providers/dataforseo-config.ts'
import type { TestSystem } from '../setup.ts'
import { appService } from '../visibility-apps.ts'

export const hour = 3_600_000

type Quote = NonNullable<
  NonNullable<Awaited<ReturnType<ReturnType<typeof visibilityService>['change']>>>['quote']
>
// The consent as the page sends it after the preview.
export const consent = (target: object, quote: Quote) => ({
  ...target,
  approval: quote.approval,
  profiles: quote.lines.map((line) => line.profile),
  maximumCents: quote.totalMaximumCents,
  priceVersion: quote.priceVersion,
  confirmed: true,
  request: quote.approval.request,
})

export async function appRuns(t: TestSystem, cleanup: AsyncDisposableStack) {
  const signal = new AbortController().signal
  const { a, owner } = t.fixture
  const worker = await t.worker()
  cleanup.defer(() => worker.close())
  // Every process of an installation signs its previews with the same key.
  const key = randomBytes(32)
  const ai = visibilityService(t.app, {}, undefined, key)
  const binding = {
    grantId: randomUUID(),
    version: 1,
    priceVersion: 1,
    validUntil: Date.now() + 48 * hour,
  }
  await t.admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,price_version,valid_until,updated_at)
     VALUES('dataforseo','{"aiSearch":true,"monthlyLimitCents":200,"dailyLimitCents":200}','simulated',$1,1,1,$2,1)`,
    [binding.grantId, binding.validUntil],
  )
  const login = { login: 'test@example.org', password: 'simulation-only', eurPerUsd: '1' }
  ai.configure({ dataforseo: { ...login, binding } }, installationMeter(t.app))
  const account = {
    ...login,
    ...{ hash: installationAccount(binding.grantId, login.login), priceVersion: 1 },
    ...{ validUntil: binding.validUntil, binding },
  }
  const service = appService()
  const seen = { reloads: 0 }
  const pass = (
    current: typeof account | undefined = account,
    stop: AbortSignal = signal,
    send = service.send,
  ) =>
    processVisibilityApps(
      worker,
      (fresh) => {
        if (fresh) seen.reloads++
        return Promise.resolve({ current, known: current ? [current] : [account] })
      },
      stop,
      send,
    )
  const rows = async <T extends Record<string, unknown>>(query: string, values: unknown[] = []) =>
    (await t.admin.query<T>(query, values)).rows
  const question = async (text: string, language: 'de' | 'en' = 'de') => {
    const doc = await storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text.slice(0, 200),
      body: {
        kind: 'prompt',
        text,
        brand: 'GartenHaus',
        market: language === 'de' ? 'DE' : 'US',
        language,
        tracked: true,
      },
    })
    return { prompt: doc.id, version: doc.version }
  }
  const call = (input: unknown, actor: Principal) =>
    ai.change(actor, a, VisibilityAction.parse(input), signal)
  const start = (prompts: Awaited<ReturnType<typeof question>>[], ...providers: VisibilityProvider[]) =>
    startAs(owner, prompts, ...providers)
  async function startAs(
    actor: Principal,
    prompts: Awaited<ReturnType<typeof question>>[],
    ...providers: VisibilityProvider[]
  ) {
    const target = { action: 'run-batch', prompts, providers }
    const quote = (await call({ action: 'quote', target }, actor))?.quote
    assert.ok(quote)
    await call(consent(target, quote), actor)
    return quote
  }
  const newest = async () => (await ai.schedulePage(owner, a)).runs[0]!
  // The next look at every call is due now.
  const later = () =>
    t.admin
      .query(`UPDATE jobs.visibility_dispatch SET next_check=0 WHERE state IN ('intent','accepted','unclear');
      UPDATE jobs.visibility_task SET checked_at=NULL; DELETE FROM jobs.visibility_app_wait`)
  async function settle() {
    await ai.runBatches(signal)
    await ai.batchesIdle()
  }
  // The spending report shows direct costs only to an installation that knows itself, so the epoch is named.
  async function report(run: string) {
    await t.admin.query('BEGIN')
    try {
      await t.admin.query("SELECT set_config('cf.epoch',$1,true)", [t.epoch])
      return await rows(
        `SELECT x.result,x.usd::float8 AS usd,x.lost::float8 AS lost FROM app.workspace w
         CROSS JOIN LATERAL billing.spending_visibility(w.organization_id,0,$2) x WHERE w.id=$1 AND x.id=$3`,
        [a, Date.now(), run],
      )
    } finally {
      await t.admin.query('COMMIT')
    }
  }
  const usage = () =>
    rows<{ maximum: number; cost: number | null }>(
      'SELECT maximum_cents AS maximum,cost_cents AS cost FROM app.provider_usage ORDER BY created_at,id',
    )
  const age = (ms: number) =>
    t.admin.query(
      `UPDATE jobs.visibility_dispatch SET sent_at=sent_at-$1 WHERE state IN ('intent','accepted','unclear')`,
      [ms],
    )
  return {
    ...{ a, owner, worker, ai, account, service, seen, signal, key },
    ...{ pass, rows, report, question, start, startAs, newest, later, settle, usage, age },
  }
}
