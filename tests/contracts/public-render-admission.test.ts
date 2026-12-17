import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  Accepted,
  AuditJobInput,
  Operation,
  PublicAudit,
  PublicStatus,
  renderPageLimit,
} from '@crawlfoundry/contracts/audit'
import { AuditDetails, WorkPackage } from '@crawlfoundry/contracts/evidence'
import { AssetRequestPath, assetRequestLimit } from '@crawlfoundry/contracts/fetch'
import { prepare, processAudit } from '@crawlfoundry/core/worker'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { publicGoogle, publicSite } from '../public-https.ts'

await test('rendering and resource status require public proof and stay single-run', async (t) => {
  const previous = process.env.CF_RENDER_ENABLED
  t.after(() => {
    if (previous === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = previous
  })
  delete process.env.CF_RENDER_ENABLED
  await using handles = new AsyncDisposableStack()
  const google = publicGoogle()
  const site = handles.use(await local({ providers: google.providers, worker: false }))
  const { pg, owner, worker, connect, approve, revoke, pulse } = await publicSite(handles, site, google)
  await connect()
  const profile = await approve()
  await pulse(profile)
  const path = 'sources/public-https'
  const status = async () => PublicStatus.parse(await ok(await owner.call(path)))
  const { approval, rendering } = await status()
  assert.ok(approval)
  assert.equal(rendering, undefined)
  assert.equal(renderPageLimit, 50)
  const base = {
    approvalId: approval.approvalId,
    version: approval.version,
    origin: google.origin,
    confirmed: true,
    pageLimit: renderPageLimit,
  }
  const rendered = { ...base, render: true }
  const post = (route: string, input: unknown, key: string = randomUUID(), who = owner) =>
    who.call(route, input, site.fixture.a, { 'Idempotency-Key': key })
  const start = (input: unknown, key?: string, who = owner) => post(path + '/start', input, key, who)
  const accept = async (input: unknown, key?: string) => {
    const response = await start(input, key)
    const result: unknown = await response.json()
    assert.equal(response.status, 202, JSON.stringify(result))
    return Accepted.parse(result).operationId
  }
  const proofs = () => google.calls.filter((p) => p === '/webmasters/v3/sites').length
  const before = proofs()
  for (const input of [
    { ...base, sitemap: false },
    { ...base, scope: {} },
    { ...base, scope: { maxDepth: 1 }, packageId: randomUUID() },
    { ...base, scope: { maxDepth: 0 } },
    { ...base, scope: { maxDepth: 25 } },
    { ...base, scope: { include: ['/shop?sort=2'] } },
    { ...base, scope: { include: ['/shop/../other'] } },
    { ...base, scope: { exclude: Array.from({ length: 101 }, (_, i) => '/x' + i) } },
    { ...base, scope: { exclude: ['/admin'] } },
    { ...base, sitemap: true, packageId: randomUUID() },
    { ...base, sitemap: true, pageLimit: 1 },
  ])
    assert.equal((await start(input)).status, 400)
  assert.equal((await post('audits', { mode: 'http', pageLimit: 3, sitemap: true })).status, 400)
  assert.equal((await start(rendered)).status, 503)
  process.env.CF_RENDER_ENABLED = '1'
  assert.equal((await status()).rendering, true)
  for (const patch of [{ pageLimit: renderPageLimit + 1 }, { render: false }, { confirmed: false }])
    assert.equal((await start({ ...rendered, ...patch })).status, 400)
  for (const mode of ['sample', 'http', 'export']) {
    const input = { mode, pageLimit: 1, render: true }
    assert.equal((await post('audits', input)).status, 400)
    assert.equal(AuditJobInput.safeParse(input).success, mode === 'http')
  }
  const files = [{ path: '/', html: '<p>Garden</p>' }]
  const upload = { mode: 'export', pageLimit: 1, render: true, files }
  assert.equal((await post('imports', upload)).status, 400)
  const plan = {
    ...rendered,
    // A series keeps its own smaller page limit.
    pageLimit: 10,
    requestId: randomUUID(),
    cadence: 'hourly',
    firstAt: (Math.floor(Date.now() / 60_000) + 3) * 60_000,
    runs: 2,
    zone: 'UTC',
  }
  assert.equal((await post(path + '/schedule', plan)).status, 400)
  // A scoped series is valid for HTML only. A single-run approval still cannot schedule it.
  const scoped = { ...plan, scope: { maxDepth: 2 } }
  assert.equal((await post(path + '/schedule', scoped)).status, 400)
  assert.equal((await post(path + '/schedule', { ...scoped, render: undefined })).status, 409)
  assert.equal(
    (await post(path + '/schedule', { ...plan, render: undefined, scope: { maxDepth: 0 } })).status,
    400,
  )
  const other = await featureClient(site, 'other')
  const key = randomUUID()
  assert.equal((await start(rendered, key, other)).status, 404)
  assert.equal(proofs(), before)
  const first = await accept(rendered, key)
  delete process.env.CF_RENDER_ENABLED
  assert.equal(await accept(rendered, key), first)
  assert.equal((await start(rendered, key, other)).status, 404)
  assert.equal((await start(base, key)).status, 409)
  assert.equal((await start({ ...rendered, sitemap: true }, key)).status, 409)
  assert.equal((await start({ ...rendered, scope: { maxDepth: 1 } }, key)).status, 409)
  assert.equal((await start(rendered)).status, 503)
  assert.equal(proofs(), before + 1)
  process.env.CF_RENDER_ENABLED = '1'
  // A direct write outside the interactive public lease is refused before admission.
  const copy = (id: string, input = 'input') =>
    pg.query(
      `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,
         created_at,status,result_id,price,price_version,access_revision)
       SELECT gen_random_uuid(),organization_id,workspace_id,customer_id,actor,${input},
         created_at,'queued',gen_random_uuid(),price,price_version,access_revision
       FROM jobs.operation WHERE id=$1`,
      [id],
    )
  await assert.rejects(copy(first), { code: '42501' })

  const baseline = async (id: typeof first, fallback: boolean) => {
    const adapter = samples(
      undefined,
      ({ path }) =>
        Promise.resolve({ ok: true, path, status: 200, redirects: 0, html: '<h1>Garden</h1>' }),
      {
        ready: () => Promise.resolve(true),
        render: ({ html }) =>
          Promise.resolve(fallback ? { ok: false, reason: 'timeout' } : { ok: true, html }),
      },
    )
    await processAudit(worker, adapter, id)
    const { auditId } = Operation.parse(await ok(await owner.call('operations/' + id)))
    assert.ok(auditId)
    const report = AuditDetails.parse(await ok(await owner.call('audits/' + auditId + '/details')))
    const source = fallback ? 'http' : 'rendered'
    assert.equal(report.summary.source, source)
    if (fallback) assert.equal(report.summary.coverage, 'partial')
    const finding = report.pages[0]?.findings.find((item) => item.rule === 'title_missing')
    assert.ok(finding)
    const input = { auditId, urlId: finding.urlId, rule: finding.rule }
    const task = WorkPackage.parse(await ok(await owner.call('work-packages', input)))
    assert.ok(task.before.state === 'retained')
    assert.equal(task.before.snapshot?.source, source)
    await ok(await owner.call('work-packages/' + task.packageId + '/decision', { decision: 'applied' }))
    return task.packageId
  }
  const packageId = await baseline(first, false)
  const fallback = await baseline(await accept(rendered), true)
  const checked = proofs()
  assert.equal((await start({ ...base, packageId })).status, 409)
  assert.equal((await start({ ...rendered, packageId: fallback })).status, 409)
  assert.equal(proofs(), checked)
  delete process.env.CF_RENDER_ENABLED
  const retry = await accept({ ...base, packageId: fallback })
  const html = samples(undefined, ({ path }) =>
    Promise.resolve({ ok: true, path, status: 200, redirects: 0, html: '<title>Garden</title>' }),
  )
  await processAudit(worker, html, retry)
  assert.equal(Operation.parse(await ok(await owner.call('operations/' + retry))).status, 'completed')
  process.env.CF_RENDER_ENABLED = '1'
  const selection = { maxDepth: 1, include: ['/garden'], exclude: ['/garden/old'] }
  const restrictedKey = randomUUID()
  const restricted = await accept({ ...base, scope: selection }, restrictedKey)
  const observed: string[] = []
  await processAudit(
    worker,
    samples(undefined, ({ path, scope, device }) => {
      // Rule set 13: desktop requests keep the same selection.
      assert.deepEqual(scope, selection)
      observed.push((device ? 'desktop ' : '') + path)
      return Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html:
          path === '/'
            ? '<a href="/garden">Start</a><a href="/garden/old/">Older</a>'
            : '<a href="/garden/deep">Next</a>',
      })
    }),
    restricted,
  )
  assert.deepEqual(
    observed.filter((path) => !path.startsWith('desktop ')),
    ['/', '/garden'],
  )
  assert.deepEqual(observed.filter((path) => path.startsWith('desktop ')).toSorted(), [
    'desktop /',
    'desktop /garden',
  ])
  const { auditId } = Operation.parse(await ok(await owner.call('operations/' + restricted)))
  assert.ok(auditId)
  const summary = AuditDetails.parse(
    await ok(await owner.call('audits/' + auditId + '/details')),
  ).summary
  assert.deepEqual(summary.crawlLimits, { maxDepth: 1, included: 1, excluded: 1 })
  assert.equal(summary.coverage, 'partial')
  assert.doesNotMatch(JSON.stringify(summary), /garden\/old/)

  // Resource status is an explicit, confirmed single run of the approved public site.
  const assets = { ...base, assets: true }
  assert.equal(assetRequestLimit, 500)
  assert.ok(AssetRequestPath.safeParse('/theme/site.css').success)
  for (const item of ['/shop', '/../app.js', '//other.example/app.js'])
    assert.equal(AssetRequestPath.safeParse(item).success, false)
  for (const pageLimit of [1, 25]) assert.ok(PublicAudit.safeParse({ ...assets, pageLimit }).success)
  for (const mode of ['sample', 'http', 'export']) {
    const input = { mode, pageLimit: 1, assets: true }
    assert.equal((await post('audits', input)).status, 400)
    assert.equal(AuditJobInput.safeParse(input).success, mode === 'http')
  }
  assert.equal((await post('imports', { ...upload, render: undefined, assets: true })).status, 400)
  const series = { ...scoped, render: undefined, assets: true }
  assert.equal((await post(path + '/schedule', series)).status, 400)
  const marked = proofs()
  for (const patch of [
    { assets: false },
    { assets: 'true' },
    { confirmed: false },
    { render: true },
    { packageId: randomUUID() },
  ])
    assert.equal((await start({ ...assets, ...patch })).status, 400)
  // The same request key cannot add or drop the resource status afterwards.
  assert.equal((await start({ ...base, scope: selection, assets: true }, restrictedKey)).status, 409)
  const assetKey = randomUUID()
  assert.equal((await start(assets, assetKey, other)).status, 404)
  assert.equal(proofs(), marked)
  const chosen = { ...assets, scope: selection, sitemap: true }
  const resources = await accept(chosen, assetKey)
  assert.equal(await accept(chosen, assetKey), resources)
  assert.equal((await start(chosen, assetKey, other)).status, 404)
  assert.equal((await start({ ...chosen, assets: undefined }, assetKey)).status, 409)
  assert.equal(proofs(), marked + 1)
  assert.equal((await start({ ...assets, approvalId: randomUUID() })).status, 409)
  const persisted = async (id: string) =>
    (
      await pg.query<{ input: unknown; approval: string | null; verified: boolean }>(
        `SELECT input,public_https_approval_id approval,owner_verified_at IS NOT NULL verified
         FROM jobs.operation WHERE id=$1`,
        [id],
      )
    ).rows[0]
  const stored = await persisted(resources)
  assert.deepEqual(stored, {
    input: { mode: 'http', pageLimit: renderPageLimit, assets: true, sitemap: true, scope: selection },
    approval: profile.approvalId,
    verified: true,
  })
  assert.equal(AuditJobInput.parse(stored?.input).assets, true)
  assert.equal(AuditJobInput.parse((await persisted(restricted))?.input).assets, undefined)
  // Without a dedicated database guard this plain HTTP copy would only fail at COMMIT.
  await assert.rejects(copy(resources, `'{"mode":"http","pageLimit":1,"assets":true}'::jsonb`), {
    code: '42501',
  })
  await ok(await owner.call('operations/' + resources + '/cancel', { confirmed: true }))
  assert.equal(
    Operation.parse(await ok(await owner.call('operations/' + resources))).status,
    'cancelled',
  )

  assert.equal((await start({ ...rendered, scope: selection, packageId })).status, 400)
  const job = await accept({ ...rendered, packageId })
  const lease = await work.claim(worker, job, Date.now())
  assert.ok(lease)
  const step = await prepare(worker, lease, Date.now())
  assert.ok(step?.action === 'run')
  assert.equal(step.input.render, true)
  assert.equal(step.target.publicApprovalId, profile.approvalId)
  assert.equal(step.target.approvalId, null)
  await revoke(profile.approvalId)
  assert.equal(await work.renew(worker, lease), false)
  assert.equal((await start(assets)).status, 409)
})
