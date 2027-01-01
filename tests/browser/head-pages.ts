import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Locator } from 'playwright'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { pathTable } from '../../apps/web/src/paths.ts'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { connections } from './agents.ts'
import { chatServer, everything } from './chat-server.ts'
import { seedBacklinks } from './backlinks-seed.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { discovery } from './keyword-discovery-fixture.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'
import { resultPages } from './result-pages-fixture.ts'

export type Template = (typeof pathTable)[number]

// Pages before the sign-in and between two programs have no top bar. A new address belongs to
// the pattern unless it is named here.
const without = new Set<Template>([
  ...(['/setup', '/setup/$page', '/setup/$page/$setup'] as const),
  ...(['/invite', '/reset', '/email', '/oauth/consent', '/connect/$request'] as const),
])
// Former addresses and windows over a page that is opened on its own.
const same = new Set<Template>([
  ...(['/start', '/new', '/operator', '/operator/$section', '/betreiber'] as const),
  ...(['/betreiber/$section', '/admin/payments/$setup', '/admin/providers/$setup'] as const),
  ...(['/o/$org/settings/connections/$service', '/o/$org/checks/$n'] as const),
  '/o/$org/w/$ws/settings/connections/$service',
])
export const everyPage = pathTable.filter((template) => !without.has(template) && !same.has(template))

const phrase = 'hochzeitsfotograf für große feiern im bergischen land'
const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
const modules = { ranked: 1, pages: 1, totals: 1, history: 0, rivals: 1, links: 1, domains: 1 }

// The product with something on every page, and the address of one object for every template.
export async function furnished() {
  const { providers } = googleFixture()
  const p = await product(providers, () => 'fixture-gsc', undefined, {
    marketPurchases: true,
  })
  const { site, page, context } = p
  const { a, org } = site.fixture
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === a)
  assert.ok(own)
  const owner = await featureClient(site, 'owner')
  const fill = overviewFixture(site, owner)
  const save = async (title: string, body: unknown) => {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  await fill.connect('gsc', 'sc-domain:garten.example')
  const [first] = await fill.keywords(
    [
      [phrase, 720],
      ['rosen pflegen', 390],
      ['hochbeet kaufen', 210],
    ],
    true,
  )
  await fill.position(first)
  await fill.competitor()
  await fill.visibility()
  for (const domain of rivals)
    await ok(await owner.call('competitors/pool', { domain, state: 'confirmed' }, a, {}, 'PUT'))
  await (
    await fill.audit(a)
  )()
  await (
    await fill.audit(a)
  )()
  await seedProfiles(site.urls.migrate, a, [
    { domain: own.domain, scale: 1, seed: 7, ages: { ...modules, linkDays: 0, linkChanges: 0 }, rivals },
    { domain: rivals[0]!, scale: 1, seed: 9, ages: modules, rivals: rivals.slice(1) },
  ])
  await seedBacklinks(site.urls.migrate, a, own.domain, rivals, { gaps: true })
  await save('Ergebnisse der Gartensaison', {
    ...{ kind: 'report', language: 'de', layout: 'ledger', intro: 'Die Saison hat begonnen.' },
    period: { from: '2026-03-01', to: '2026-03-31' },
    sections: [
      {
        ...{
          heading: 'Sichtbarkeit',
          text: 'Mehr Seiten gefunden.',
          date: '2026-03-31',
          source: 'Intern',
        },
        metrics: [{ label: 'Suchanfragen', value: '32', previous: '25', change: '+7' }],
      },
    ],
  })
  await save('Rosen im Laden', {
    ...{ kind: 'note', category: 'offer', chamber: 'client', origin: null, tags: [] },
    ...{ content: 'Der Garten verkauft Rosen.', reviewed: true },
  })
  await (await connections(p)).create({ label: 'Wochenbericht', selection: 'allIncludingFuture' })
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', discovery(a, release).handle)
  await context.route(
    '**/api/v1/workspaces/*/result-pages/**',
    resultPages(a, release, 'garten.example').handle,
  )
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(home)
  const orgHome = home.replace(/\/w\/.*$/, '')
  const main = page.getByRole('main')
  // Some objects are named by an address only the page itself knows.
  const lead = async (from: string, link: (main: Locator) => Locator, to: RegExp) => {
    await page.goto(site.origin + from)
    await link(main).first().click()
    await page.waitForURL((url) => to.test(url.pathname), { waitUntil: 'commit' })
    return new URL(page.url()).pathname.split('/').at(-1)!
  }
  const button = (name: string | RegExp) => (main: Locator) => main.getByRole('button', { name })
  const word = {
    page: await lead(home + '/audit/pages', (main) => main.locator('tbody .btn.link'), /\/page\//),
    phrase: await lead(
      home + '/keywords/library',
      (main) => main.locator('tbody').getByText('rosen pflegen', { exact: true }),
      /\/keywords\/k\//,
    ),
    report: await lead(home + '/reports', button('Ergebnisse der Gartensaison'), /\/reports\/\d/),
    note: await lead(home + '/knowledge/notes', button(/^Rosen im Laden/), /\/knowledge\/\d/),
    task: await lead(
      home + '/audit/findings/title_missing',
      button(/^Arbeitspaket anlegen/),
      /\/actions\/packages\/\d/,
    ),
  }
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  await pg.end()
  // Only the page of the conversations knows that questions are allowed. The others stay as they
  // are where nobody turned them on.
  const chats = await chatServer(p)
  chats.on = home + '/chat'
  const parts = everything(home).filter(({ kind }) => kind !== 'display')
  const asked = chats.add('Wie stehen meine Rosen da?', 'rankings', Date.now(), [
    ['Wie stehen meine Rosen da?', { parts }],
  ])
  const inOrg = (rest: string) => orgHome + rest
  const inSite = (rest: string) => home + rest
  const addresses: Partial<Record<Template, string>> = {
    '/admin/$section': '/admin/system',
    '/admin/users/$user': '/admin/users/~' + site.fixture.owner.subject,
    '/admin/organizations/$team': '/admin/organizations/~' + org,
    '/o/$org/settings/$section': inOrg('/settings/agents'),
    '/o/$org/settings/agents/$n': inOrg('/settings/agents/1'),
    '/o/$org/settings/agents/connect/$program': inOrg('/settings/agents/connect/claude'),
    '/o/$org/jobs/$n': inOrg('/jobs/1'),
    '/o/$org/w/$ws/overview/$tab': inSite('/overview/visitors'),
    '/o/$org/w/$ws/chat/$chat': inSite('/chat/~' + asked.chat.id),
    '/o/$org/w/$ws/audit/$view': inSite('/audit/findings'),
    '/o/$org/w/$ws/audit/findings/$rule': inSite('/audit/findings/title_missing'),
    '/o/$org/w/$ws/audit/page/$page': inSite('/audit/page/' + word.page),
    '/o/$org/w/$ws/audit/runs/$n/findings/$rule': inSite('/audit/runs/1/findings/title_missing'),
    '/o/$org/w/$ws/audit/runs/$n/page/$page': inSite('/audit/runs/1/page/' + word.page),
    '/o/$org/w/$ws/audit/runs/$n/$view': inSite('/audit/runs/1/findings'),
    '/o/$org/w/$ws/audit/compare/$compare': inSite('/audit/compare/1...2'),
    '/o/$org/w/$ws/actions/$view': inSite('/actions/agents'),
    '/o/$org/w/$ws/actions/packages/$n': inSite('/actions/packages/' + word.task),
    '/o/$org/w/$ws/keywords/k/$phrase': inSite('/keywords/k/' + word.phrase),
    '/o/$org/w/$ws/keywords/results/$phrase/$view': inSite('/keywords/results/rosen%20pflegen/history'),
    '/o/$org/w/$ws/keywords/results/$phrase': inSite('/keywords/results/rosen%20pflegen'),
    '/o/$org/w/$ws/rankings/losses/$phrase': inSite('/rankings/losses/rosen%20pflegen'),
    '/o/$org/w/$ws/backlinks/opportunities/$list': inSite('/backlinks/opportunities/lost'),
    '/o/$org/w/$ws/knowledge/$n': inSite('/knowledge/' + word.note),
    '/o/$org/w/$ws/content/page/$page': inSite('/content/page/' + word.page),
    '/o/$org/w/$ws/content/planning/$phrase': inSite('/content/planning/rosen%20pflegen'),
    '/o/$org/w/$ws/content/compare/$page': inSite('/content/compare/' + word.page),
    '/o/$org/w/$ws/content/runs/$n/page/$page': inSite('/content/runs/1/page/' + word.page),
    '/o/$org/w/$ws/reports/$n': inSite('/reports/' + word.report),
    '/o/$org/w/$ws/domain/$tab': inSite('/domain/rankings'),
    '/o/$org/w/$ws/competitors/duel/$a/$b': inSite('/competitors/duel/' + own.domain + '/' + rivals[0]),
    '/o/$org/w/$ws/settings/$section': inSite('/settings/crawler'),
    '/tools/$tool': '/tools/links',
  }
  const address = (template: Template) =>
    addresses[template] ??
    template.replace('/o/$org/w/$ws', home).replace('/o/$org', orgHome).replaceAll('$n', '1')
  return { ...p, home, orgHome, org, address }
}
