// Every area without data shows the one shared empty state: the shape of its
// later content faded behind, a title and the first real step in front. No page
// shows example figures as if they were measured, every tab of an area keeps the
// same state, and the frame keeps its height from tab to tab.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'

await test('empty areas show the shared state with a real first step and no examples', async () => {
  await using p = await product()
  const { page, site } = p
  const links = await page.evaluate(() =>
    [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? ''),
  )
  const ws = links.find((h) => /^\/o\/[^/]+\/w\/[^/?]+/.test(h))?.match(/^\/o\/[^/]+\/w\/[^/?]+/)?.[0]
  const org = links.find((h) => /^\/o\/[^/?]+/.test(h))?.match(/^\/o\/[^/?]+/)?.[0]
  assert.ok(ws && org)
  const state = page.locator('.empty-state').first()
  const open = async (path: string) => {
    await page.goto(site.origin + path)
    await state.waitFor()
  }
  const examples = /Beispieldaten|Beispiel-Website|Example data|alpenrad/i

  // Dashboard: a failed permission check offers a way back to the first step.
  await page.route('**/api/v1/workspaces/*/settings', (route) => route.abort(), { times: 1 })
  await page.goto(site.origin + '/')
  await page.getByRole('alert').getByRole('button', { name: 'Erneut versuchen' }).click()
  // No example switch and no example figures, the period stays.
  await state.waitFor()
  assert.equal(await page.getByRole('button', { name: 'Beispiele ansehen' }).count(), 0)
  await state.getByRole('heading', { name: 'Noch keine Messdaten' }).waitFor()
  await state.getByRole('button', { name: 'Datenquelle verbinden' }).click()
  await page.getByRole('dialog', { name: /^Datenquelle für / }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.doesNotMatch(await page.locator('main').innerText(), examples)

  // The backdrop is inert, hidden from assistive technology and holds no figures.
  const backdrop = state.locator('.es-backdrop')
  assert.equal(await backdrop.getAttribute('aria-hidden'), 'true')
  assert.doesNotMatch(await backdrop.innerText(), /\d/)

  // Site Audit, R1: every tab shows the same state and start, at the same height.
  await open(ws + '/audit')
  const heights: number[] = []
  for (const tab of ['Übersicht', 'Befunde', 'Seiten', 'Statistiken', 'Crawls']) {
    await page.locator('.audit-screen nav.tabs').getByRole('button', { name: tab, exact: true }).click()
    await state.getByRole('heading', { name: 'Noch kein Prüflauf' }).waitFor()
    heights.push(Math.round((await state.boundingBox())?.height ?? 0))
  }
  assert.equal(new Set(heights).size, 1, 'tab heights ' + heights.join(', '))

  // Overview: tiles instead of example figures, the source tabs connect in place.
  await page.goto(site.origin + ws)
  await page.locator('.ov-setup').waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(), examples)
  await open(ws + '/overview/search')
  await state.getByRole('heading', { name: 'Noch keine Suchdaten' }).waitFor()

  // An old agents link opens the agents of the Action Center.
  await page.goto(site.origin + ws + '/overview/agents')
  await page.waitForURL(/\/actions\/agents$/)

  // Organization reports open the reports of a website instead of a dead end.
  await page.goto(site.origin + org + '/reports')
  await page.waitForURL(/\/w\/[^/]+\/reports$/)
  assert.equal(await page.getByText('Dieses Ziel ist nicht verfügbar').count(), 0)

  // Areas without data: the same state, no example rows.
  for (const [path, title] of [
    [ws + '/rankings', 'Noch kein Keyword wird beobachtet'],
    [ws + '/content', 'Welche Seiten lohnen sich?'],
    [ws + '/content/planning', 'Welche Seiten fehlen dir?'],
    [ws + '/ai/prompts', 'Nennen dich ChatGPT und Google?'],
    [ws + '/knowledge', 'Was macht dein Unternehmen aus?'],
    [ws + '/knowledge/notes', 'Noch keine Notizen'],
    [ws + '/domain', undefined],
  ] as const) {
    await open(path)
    if (title) await state.getByRole('heading', { name: title }).waitFor()
    assert.doesNotMatch(await page.locator('main').innerText(), examples, path)
  }

  // Dark theme: the front stays readable over the faded backdrop.
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  const contrast = await state.locator('.es-title').evaluate((el) => getComputedStyle(el).color)
  assert.notEqual(contrast, 'rgb(0, 0, 0)')
  p.clean()
})
