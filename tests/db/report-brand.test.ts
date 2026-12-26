// The brand of the organization without a website in between, and a proposal from the start
// page of the own website (report_brands.sql).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { SaveOrganizationBrand } from '@crawlfoundry/contracts/shared-reports'
import { reportBrand, reportDelivery } from '@crawlfoundry/core'
import { readCompanyPage } from '@crawlfoundry/core/company-brief'
import { listScopes, work, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

const fails = (code: string) => (error: unknown) => (error as { code?: string }).code === code
async function stamp(t: TestSystem, who: Principal & { kind: 'session' }, site: typeof t.fixture.a) {
  const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
  assert.ok(scope)
  return { ...who, expectedAccess: scope.stamp }
}
const draft = (agency: string, version: number): SaveOrganizationBrand => ({
  version,
  brand: {
    ...{ agency, initials: 'SN', contact: null, footer: null, primary: '#1f4e5f', accent: '#e08a3c' },
    ...{ font: 'modern', logoLight: null, logoDark: null },
  },
  senderName: 'Studio Nord',
  replyTo: 'team@studio.example',
})

await test('the default of the organization is one brand, with or without a website', async () => {
  await using t = await setup()
  const { a, org, foreignOrg, owner, reader, other } = t.fixture
  const boss = await stamp(t, owner, a)
  const { organizationBrand, saveOrganizationBrand } = reportBrand
  assert.deepEqual(await organizationBrand(t.app, boss, org), {
    ...{ organizationId: org, canChange: true, brand: null },
  })
  const saved = await saveOrganizationBrand(t.app, boss, org, draft('Studio Nord', 0))
  assert.equal(saved.brand?.version, 1)
  // The website shows the same record, and a change there appears here.
  const state = await reportDelivery.brand(t.app, boss, a)
  assert.deepEqual([state.organization, state.site], [saved.brand, null])
  await reportDelivery.saveBrand(t.app, boss, a, { scope: 'org', ...draft('Studio Süd', 1) })
  assert.equal((await organizationBrand(t.app, boss, org)).brand?.brand.agency, 'Studio Süd')
  // An older state never overwrites a newer one.
  await assert.rejects(saveOrganizationBrand(t.app, boss, org, draft('Alt', 1)), fails('conflict'))
  await assert.rejects(
    saveOrganizationBrand(t.app, boss, org, {
      ...draft('Hell', 2),
      brand: { ...draft('Hell', 2).brand, primary: '#ffff00' },
    }),
  )
  // Readers see it, only owners and administrators change it, others learn nothing.
  const guest = await stamp(t, reader, a)
  assert.equal((await organizationBrand(t.app, guest, org)).canChange, false)
  await assert.rejects(saveOrganizationBrand(t.app, guest, org, draft('Nein', 2)), fails('forbidden'))
  await assert.rejects(organizationBrand(t.app, other, org), fails('forbidden'))
  await assert.rejects(organizationBrand(t.app, boss, foreignOrg), fails('forbidden'))
})

await test('the own start page proposes a brand and stores nothing', async () => {
  await using t = await setup()
  const { a, org, owner, reader, other } = t.fixture
  await t.admin.query(
    "UPDATE app.workspace SET domain='garten.de',origin='https://garten.de' WHERE id=$1",
    [a],
  )
  const boss = await stamp(t, owner, a)
  const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(40)])
  const asked: string[] = []
  const fetch: FetchPage = async ({ origin, path, resource }, _signal, authorize) => {
    assert.equal(await authorize?.(), true)
    asked.push(`${resource ?? 'page'} ${origin}${path}`)
    const answer = { ok: true as const, path, status: 200, redirects: 0 }
    if (resource === 'image')
      return { ...answer, html: '', image: { type: 'image/png', data: png.toString('base64') } }
    return {
      ...answer,
      html: '<title>Garten</title><meta name="theme-color" content="#0a5c36"><img class="logo" src="/logo.png">',
    }
  }
  await assert.rejects(reportBrand.suggestBrand(t.app, boss, a), fails('not_configured'))
  await using ending = new AsyncDisposableStack()
  const worker = await t.worker()
  ending.defer(() => worker.close())
  await work.markSiteCrawl(worker, true)
  const pending = reportBrand.suggestBrand(t.app, boss, a)
  for (let i = 0; i < 100 && !(await readCompanyPage(worker, fetch, new AbortController().signal)); i++)
    await delay(50)
  const { logoLight, ...rest } = await pending
  assert.deepEqual(rest, {
    ...{
      url: 'https://garten.de/',
      reached: true,
      primary: '#0a5c36',
      accent: null,
      font: null,
      logoDark: null,
    },
  })
  assert.equal(logoLight, 'data:image/png;base64,' + png.toString('base64'))
  assert.deepEqual(asked, ['page https://garten.de/', 'image https://garten.de/logo.png'])
  assert.equal((await reportBrand.organizationBrand(t.app, boss, org)).brand, null)
  await assert.rejects(reportBrand.suggestBrand(t.app, other, a), fails('not_found'))
  const guest = await stamp(t, reader, a)
  await assert.rejects(reportBrand.suggestBrand(t.app, guest, a), fails('forbidden'))
  // A page that cannot be read is an answer, not an error.
  const failing = reportBrand.suggestBrand(t.app, boss, a)
  const closed: FetchPage = () => Promise.resolve({ ok: false, reason: 'unreachable' })
  for (let i = 0; i < 100 && !(await readCompanyPage(worker, closed, new AbortController().signal)); i++)
    await delay(50)
  const { reached, primary } = await failing
  assert.deepEqual([reached, primary], [false, null])
})
