// Who may turn questions on, what they choose, and that nothing of it shows where the server
// offers no model.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { ChatOptions, LocalSetting } from '@crawlfoundry/contracts/chat'
import type { z } from 'zod'
import { chatServer } from './chat-server.ts'
import { accessibility } from './checks.ts'
import { product } from './product.ts'

await test('settings of the questions', async (t) => {
  await using p = await product()
  const { page, site } = p
  const { org: organizationId } = site.fixture
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home =
    (await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')) ?? ''
  const modules = site.origin + home.replace(/\/w\/.*/, '') + '/settings/modules'
  const chats = await chatServer(p)
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const headers = { 'X-Crawl-Release': release }
  let options: z.input<typeof ChatOptions> = {
    ...{ organizationId, revision: 0, enabled: false, fast: 'maker/old', deep: 'maker/model' },
    ...{ organizationMonthlyCents: 2000, conversationCents: 100, retentionDays: 90 },
    ...{ models: ['maker/old'], usable: [], ready: { fast: false, deep: false } },
  }
  const saved: Record<string, unknown>[] = []
  let conflict = false
  await page.route('**/organizations/*/chat-settings', (route) => {
    if (route.request().method() === 'POST') {
      const change = route.request().postDataJSON() as Record<string, unknown>
      saved.push(change)
      if (conflict)
        return route.fulfill({
          ...{ headers, status: 409 },
          json: { error: 'conflict', requestId: '00000000-0000-4000-8000-0000000000e1' },
        })
      options = {
        ...{ ...options, ...change, revision: options.revision + 1 },
        ready: { fast: true, deep: true },
      }
    }
    return route.fulfill({ headers, json: options })
  })
  const panel = page.locator('.chat-options')
  const choose = async (label: string, option: string) => {
    await panel.locator(`li:has(strong:text-is("${label}")) select`).selectOption({ label: option })
  }

  await t.test('without a model that can answer nothing shows', async () => {
    chats.on = false
    await page.goto(modules)
    await page.locator('.modules').first().waitFor()
    await page.waitForLoadState('networkidle')
    assert.equal(await panel.count(), 0)
    await page.goto(site.origin + home + '/settings')
    await page.locator('main .panel').first().waitFor()
    await page.waitForLoadState('networkidle')
    assert.equal(await page.getByText('Fragen erlauben').count(), 0)
  })

  await t.test('turning it on takes models that can answer, every choice is saved', async () => {
    const usable = ['maker/model', 'local']
    options = { ...options, models: ['maker/old', ...usable], usable }
    await page.goto(modules)
    await panel.waitFor()
    await accessibility(page)
    // What stands there at the moment the controls open again. The next change builds on it.
    await panel.evaluate((box) => {
      new MutationObserver(() => {
        if (box.querySelector(':disabled, [aria-disabled=true]')) return
        const on = box.querySelector('[role=switch]')?.getAttribute('aria-checked') ?? ''
        document.body.dataset.opened = (document.body.dataset.opened ?? '') + on + ' '
      }).observe(box, { subtree: true, attributes: true, childList: true })
    })
    await panel.getByRole('switch', { name: 'Fragen erlauben' }).click()
    await panel.getByText('Alle, die eine Website bearbeiten dürfen, können fragen.').waitFor()
    assert.deepEqual(saved.at(-1), {
      ...{ revision: 0, enabled: true, fast: 'maker/model', deep: 'maker/model' },
      ...{ organizationMonthlyCents: 2000, conversationCents: 100, retentionDays: 90 },
    })
    await choose('Schnell', 'Lokales Modell')
    await page.waitForFunction(() => !document.querySelector('.chat-options [aria-disabled=true]'))
    await choose('Löschen nach', '30 Tagen')
    await page.waitForFunction(() =>
      document.querySelector('.chat-options')?.textContent?.includes('30 Tagen'),
    )
    await assertSaved(2, { revision: 2, enabled: true, fast: 'local', retentionDays: 30 })
    assert.match(await page.evaluate(() => document.body.dataset.opened ?? ''), /^(true )+$/)
  })

  await t.test('a change made elsewhere in the meantime is not overwritten', async () => {
    conflict = true
    await panel.getByRole('switch', { name: 'Fragen erlauben' }).click()
    await panel.getByRole('alert').waitFor()
    assert.equal(
      await panel.getByRole('switch', { name: 'Fragen erlauben' }).getAttribute('aria-checked'),
      'true',
    )
    conflict = false
  })

  await t.test('a website shows what holds for it and leads to the switch', async () => {
    chats.on = true
    await page.goto(site.origin + home + '/settings')
    await page.getByText('Fragen erlauben').waitFor()
    await page.getByText('Schnell, Gründlich').waitFor()
    await page.getByRole('link', { name: 'In der Organisation ändern' }).click()
    await panel.waitFor()
    assert.equal(page.url(), modules)
  })

  await t.test('the operator checks a local model before it answers', async () => {
    const pg = new Client({ connectionString: site.urls.migrate })
    await pg.connect()
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    await pg.end()
    let local: z.input<typeof LocalSetting> = { version: 0, endpoint: null, contextTokens: null }
    let fits = false
    const sent: unknown[] = []
    await page.route('**/operator/providers/local-chat', (route) => {
      if (route.request().method() === 'POST') {
        const { endpoint } = route.request().postDataJSON() as typeof local
        sent.push(endpoint)
        if (!fits)
          return route.fulfill({
            ...{ headers, status: 409 },
            json: { error: 'not_configured', requestId: '00000000-0000-4000-8000-0000000000e2' },
          })
        local = { version: local.version + 1, endpoint, contextTokens: endpoint && 131_072 }
      }
      return route.fulfill({ headers, json: local })
    })
    await page.goto(site.origin + '/admin/providers/local-chat')
    const dialog = page.getByRole('dialog', { name: 'Lokales Modell' })
    const save = dialog.getByRole('button', { name: 'Prüfen und speichern' })
    await dialog.waitFor()
    assert.equal(await save.isDisabled(), true)
    await dialog.getByRole('textbox', { name: 'Modell' }).fill('qwen3:14b')
    // A name instead of an address could lead anywhere.
    await dialog.getByRole('textbox', { name: 'IP-Adresse' }).fill('ollama.lan')
    assert.equal(await save.isDisabled(), true)
    await dialog.getByRole('textbox', { name: 'IP-Adresse' }).fill('192.168.0.20')
    await accessibility(page)
    await save.click()
    await dialog.getByText('Das Modell hat die Prüfung nicht bestanden.').waitFor()
    fits = true
    await save.click()
    await dialog.waitFor({ state: 'detached' })
    const endpoint = { host: '192.168.0.20', port: 11434, model: 'qwen3:14b' }
    assert.deepEqual(sent, [endpoint, endpoint])
    await page
      .getByRole('listitem')
      .filter({ hasText: 'Lokales Modell' })
      .getByText('Funktioniert')
      .waitFor()
  })

  async function assertSaved(from: number, expected: Record<string, unknown>) {
    await page.waitForLoadState('networkidle')
    assert.ok(saved.length > from)
    const last = saved.at(-1) ?? {}
    for (const [name, value] of Object.entries(expected)) assert.equal(last[name], value, name)
  }
})
