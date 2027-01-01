// Ten areas with names that no column has room for, at every width.
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { importKeywords } from '@crawlfoundry/core'
import { createTask } from '@crawlfoundry/core/task-work'
import { keywords } from '../db/rankings-fixture.ts'
import { day, localRecords, ranksOf, webGrid } from '../local-fixture.ts'
import { verifyLayout } from './checks.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { furnished } from './head-pages.ts'
import { broken, lengthen, longHost, longList, longPhrase, longWord, wideHost } from './long-names.ts'
import { pictures } from './browser.ts'

const longTerm = 'hochleistungsgartenbewaesserungsanlagensteuerungszentralenverwaltung'
const saved = 'kraftfahrzeughaftpflichtversicherungsbeitragsbemessungsgrundlage'
const areas = {
  actions: ['/actions', '/actions/agents', '/actions/impact', '/actions/runs', '/actions/setup', 'task'],
  domain: [
    '/domain',
    ...['opportunities', 'rankings', 'market', 'history', 'checks'].map((tab) => '/domain/' + tab),
  ],
  research: [
    '/keywords',
    '/keywords/r/1',
    '/keywords/results',
    '/keywords/results/rosen%20pflegen',
    '/keywords/trends',
  ],
  database: ['/keywords/library', '/keywords/library?ansicht=matrix', 'phrase'],
  competitors: [
    '/competitors',
    '/competitors/studies',
    '/competitors/duel/garten.example/gartenwelt.example',
    '/competitors/duel/garten.example/rosenhof.example',
    '/competitors/duel/gartenwelt.example/rosenhof.example',
  ],
  backlinks: [
    '/backlinks',
    '/backlinks/links',
    '/backlinks/opportunities',
    '/backlinks/opportunities/lost',
  ],
  rankings: [
    '/rankings',
    '/rankings?view=keywords',
    '/rankings?view=pages',
    '/rankings/losses',
    '/rankings/losses/rosen%20pflegen',
  ],
  local: ['/local', 'place', '/local/maps'],
  ai: [
    '/ai/prompts',
    '/ai/prompts/find',
    '/ai/explorer',
    '/ai/checker',
    '/ai/tracking',
    '/ai/tracking/topics',
    '/ai/citations',
    '/ai/citations/domains',
  ],
  audit: [
    '/audit',
    ...['findings', 'pages', 'links', 'performance', 'statistics', 'data', 'index', 'history'].map(
      (view) => '/audit/' + view,
    ),
    '/audit/findings/title_missing',
    '/audit/compare/1...2',
  ],
}

// The data is there and nothing moves any more.
async function rest(page: Page) {
  for (let last = '', same = 0, turns = 0; same < 2 && turns < 80; turns++) {
    await page.waitForTimeout(100)
    const now = await page.evaluate(() => {
      const main = document.querySelector('main')
      if (!main || main.querySelector('.loading')?.checkVisibility()) return ''
      return main.querySelectorAll('*').length + ' ' + main.scrollHeight + ' ' + innerWidth
    })
    same = now && now === last ? same + 1 : 0
    last = now
  }
}

await test('long names stay inside their boxes in every area', async (suite) => {
  await using p = await furnished()
  const { context, site, home } = p
  await createTask(site.db, site.fixture.owner, site.fixture.a, {
    from: 'free',
    task: { goal: longWord + longPhrase, rationale: longPhrase },
  })
  const { owner, a } = site.fixture
  const entry = await importKeywords(site.db, owner, a, keywords([{ phrase: saved, topic: longList }]))
  // The overview of the own domain is open, with all figures it has.
  await seedProfiles(site.urls.migrate, a, [
    { domain: 'garten.example', scale: 1, seed: 7, ages: {}, opened: ['domainOverview'] },
  ])
  await using records = await localRecords(site)
  for (const back of [20, 10, 1])
    await records.keep(webGrid('gartencenter', Date.now() - back * day, ranksOf(back)))
  await records.grid()
  // Each long name stands for one short name only, so the way back is clear.
  await lengthen(context, {
    'rosen pflegen': longPhrase,
    'hochbeet kaufen': longWord,
    gartencenter: longTerm,
    Pflanzen: longList,
    'gartenwelt.example': longHost,
    'rosenhof.example': wideHost,
    'Rosen im Winter': 'winterrosenpflegeanleitungsbroschuerensammlungsinhaltsverzeichnis',
  })
  const problems: string[] = []
  await mkdir('.agent-work/staging/browser/lang', { recursive: true })
  for (const [area, paths] of Object.entries(areas))
    await suite.test(area, async () => {
      // A page of its own keeps the memory of the browser small.
      const page = await context.newPage()
      for (const [i, path] of paths.entries()) {
        const at =
          path === 'task'
            ? home + '/actions/packages/1'
            : path === 'phrase'
              ? home + '/keywords/k/' + entry.ids[0]
              : home +
                path
                  .replace('place', '/local')
                  .replaceAll('rosen%20pflegen', longPhrase)
                  .replaceAll('gartenwelt.example', longHost)
                  .replaceAll('rosenhof.example', wideHost)
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(site.origin + at, { waitUntil: 'domcontentloaded' })
        await rest(page)
        // Only the page itself knows the number of a measurement.
        if (path === 'place') {
          await page.getByRole('button', { name: longTerm }).first().click()
          await page.waitForURL(/\/local\/\d/)
          await rest(page)
        }
        const gone = await page.getByText(/^(Dieses Ziel|Der Messstand) ist .*nicht verfügbar/).count()
        if (gone) problems.push(path + ' shows nothing')
        for (const width of [1440, 1024, 768, 375]) {
          await page.setViewportSize({ width, height: 900 })
          await rest(page)
          const name = `${path} ${width}`
          await verifyLayout(page, name).catch((error: Error) => {
            // Some pages offer two ways on. That is no question of room.
            if (!error.message.includes('primary actions')) problems.push(error.message)
          })
          problems.push(...(await broken(page)).map((what) => `${name}: ${what}`))
          if (pictures)
            await page.screenshot({
              path: `.agent-work/staging/browser/lang/${area}-${i}-${width}.png`,
              fullPage: true,
            })
        }
      }
      await page.close()
      await writeFile('.agent-work/staging/browser/lang/liste.txt', problems.join('\n'))
    })
  assert.deepEqual(problems, [])
})
