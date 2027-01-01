import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { AxeBuilder } from '@axe-core/playwright'
import { build } from 'esbuild'
import type { Locator } from 'playwright'
import type { AccountState } from '@crawlfoundry/contracts/account'
import type { OwnClosures } from '@crawlfoundry/contracts/closure'
import type { HeaderBalance } from '@crawlfoundry/contracts/funds'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { verifyLayout } from './checks.ts'
import { withComponent } from './component-page.ts'

const org = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const session = 'a'.repeat(64)
const checkedAt = new Date(2026, 11, 23, 11, 42).getTime()

// The real header and account page around a simulated server that remembers the choice.
const component = `
  import {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {AccountLayout} from './navigation.tsx'
  import {Account} from './account.tsx'
  import {SharedWordsProvider} from '@crawlfoundry/ui'
  const root=createRoot(document.getElementById('root'))
  let key=0
  function App({billing,theme,locale,hidden:initial,name='Studio Nord',full,several}) {
    const [hidden,setHidden]=useState(initial)
    document.documentElement.dataset.theme=theme
    document.documentElement.lang=locale
    const organization={organizationId:'${org}',name,accessRevision:'${session}',
      revision:'${session}',role:'member',scope:'all',level:'work',billing,solo:false}
    const feed={getSnapshot:()=>({generation:1}),fail(error){throw error},restart(){},
      refresh:()=>fetch('/hidden').then(r=>r.json()).then(setHidden)}
    const page={feed,generation:1,connected:true,demo:false,locale,t:translator(locale),dark:theme==='dark',
      path:several?'/org/team':'/konto',search:several?{org:'${org}'}:{},toggleTheme(){},toggleLocale(){},go(){},openSite(){},href:p=>'#'+p,
      data:{identity:{subject:'one',name:'Rhea Kern',session:'${session}'},sites:[],
        ...(hidden&&{balanceHidden:true}),
        directory:{organizations:several?[organization,{...organization,organizationId:'${other}',name:'Zweite'}]:[organization],
          operator:!!full,canCreate:false,...(full&&{tools:['visibility','backlinks']})}}}
    const words={more:'Mehr',tools:'Weitere',path:'Pfad',above:'Darüber',
      back:place=>'Zurück zu '+place}
    return <SessionContext.Provider value={page}><SharedWordsProvider value={words}>
      <AccountLayout><Account/></AccountLayout></SharedWordsProvider></SessionContext.Provider>
  }
  window.addEventListener('show',({detail})=>root.render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})} key={++key}><App {...detail}/></QueryClientProvider>))
`

await test('the header shows the balance, hides it on request and never invents an amount', async (t) => {
  const css = await build({
    entryPoints: [resolve('packages/ui/src/theme.css'), resolve('apps/web/src/header-balance.css')],
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  const styles = css.outputFiles.map((file) => file.text)
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    let balance: HeaderBalance['balance'] | 'refused' | 'slow' = { source: 'unknown', reason: 'none' }
    let hidden = false
    let reads = 0
    const saved: unknown[] = []
    const slow = Promise.withResolvers<void>()
    // Nothing of this account waits in the trash.
    const open: OwnClosures = {
      session,
      name: 'Rhea Kern',
      accountClosed: false,
      accountDueAt: null,
      canPurge: false,
      organizations: [],
    }
    const account = (): AccountState => ({
      name: 'Rhea Kern',
      email: 'rhea@studio.example',
      createdAt: checkedAt,
      expiresAt: checkedAt + 86_400_000,
      otherSessions: 0,
      mail: false,
      passwordEnabled: true,
      ...(hidden && { balanceHidden: true as const }),
      purchases: { quiet: true, limitCents: 10 },
    })
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="de"><title>Konto</title><meta name="viewport" content="width=device-width"><body><div id="root"></div>',
        })
      if (path === '/api/v1/account/closure') return route.fulfill({ json: open })
      if (path === '/hidden') return route.fulfill({ json: hidden })
      if (path === '/api/v1/account') {
        if (request.method() === 'GET') return route.fulfill({ json: account() })
        const change = request.postDataJSON() as { action: string; visible: boolean }
        saved.push(change)
        hidden = !change.visible
        return route.fulfill({ json: { ok: true, account: account() } })
      }
      if (path.endsWith('/header-balance')) {
        reads++
        if (balance === 'refused')
          return route.fulfill({ status: 503, json: problemBody('unavailable', crypto.randomUUID()) })
        if (balance === 'slow') {
          await slow.promise
          return route.abort()
        }
        return route.fulfill({ json: { organizationId: org, balance } })
      }
      // The bell beside it asks for its own notices, the settings for the state of the installation.
      if (!/\/(notifications|notices)$|^\/api\/v1\/operator(\/|$)/.test(path)) errors.push(path)
      await route.abort()
    })
    await page.goto('http://127.0.0.1/')
    for (const content of styles) await page.addStyleTag({ content })
    await mount()
    const header = page.locator('header.top .header-funds')
    const amount = header.locator('strong')
    const show = async (
      options: {
        billing?: boolean
        theme?: string
        locale?: string
        name?: string
        full?: boolean
        several?: boolean
      } = {},
    ) => {
      await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('show', { detail })), {
        billing: true,
        theme: 'light',
        locale: 'de',
        hidden,
        ...options,
      })
      await page.getByRole('checkbox').first().waitFor()
    }
    const title = async (text: string) => {
      await page.getByTitle('Studio Nord · ' + text, { exact: true }).waitFor()
      // The word stays in the tooltip and for screen readers only.
      assert.doesNotMatch((await amount.allInnerTexts()).join(''), /Guthaben|Balance/)
    }
    const wide = () => page.setViewportSize({ width: 1440, height: 900 })
    await wide()

    await t.test('amount', async () => {
      balance = { source: 'wallet', availableCents: 124950 } as HeaderBalance['balance']
      await show()
      await title('Guthaben · Verfügbar 1.249,50\u00a0€')
      assert.equal(await amount.innerText(), '1.249,50\u00a0€')
      await page.getByRole('link', { name: /Guthaben · Verfügbar 1\.249,50/ }).waitFor()
      balance = { source: 'supplier', amountUsd: '48.139', eurPerUsd: '0.92', checkedAt }
      await show()
      // The dollars of the supplier and the rate stand in the tip only.
      await title(
        'Guthaben · Beim Datenanbieter 44,28\u00a0€ · 48,13\u00a0USD · 1\u00a0USD = 0,92\u00a0EUR · Stand 11:42',
      )
      assert.equal(await amount.innerText(), '44,28\u00a0€')
      if (process.env.CF_SHOTS)
        for (const theme of ['dark', 'light'])
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 844 })
            await show({ theme })
            await header.waitFor()
            await page.screenshot({
              path: `.agent-work/staging/browser/kopf-euro-${width}-${theme}.png`,
              clip: { x: 0, y: 0, width, height: 200 },
            })
          }
      await wide()
      balance = { source: 'supplier', amountUsd: '48.139', eurPerUsd: null, checkedAt }
      await show()
      await title('Guthaben · Beim Datenanbieter 48,13\u00a0USD · Stand 11:42')
      assert.equal(await amount.count(), 0)
      assert.ok(await header.locator('svg').isVisible())
    })

    await t.test('unknown is an icon, never zero', async () => {
      for (const [next, text] of [
        [{ source: 'unknown', reason: 'none' }, 'Guthaben'],
        [{ source: 'unknown', reason: 'setup' }, 'Guthaben · Noch kein Datenanbieter eingerichtet'],
        [{ source: 'unknown', reason: 'unavailable' }, 'Guthaben · Derzeit nicht abrufbar'],
        ['refused', 'Guthaben · Derzeit nicht abrufbar'],
      ] as const) {
        balance = next
        await show()
        await title(text)
        assert.equal(await amount.count(), 0)
        assert.ok(await header.locator('svg').isVisible())
        assert.doesNotMatch(await header.innerText(), /\d/)
      }
    })

    await t.test('only the operator can open provider setup from a missing balance', async () => {
      balance = { source: 'unknown', reason: 'setup' }
      await show({ full: true })
      await title('Guthaben · Noch kein Datenanbieter eingerichtet · Datenanbieter einrichten')
      assert.equal(await header.getAttribute('href'), '#/betreiber')
      await show()
      await title('Guthaben · Noch kein Datenanbieter eingerichtet')
      assert.equal(await header.getAttribute('href'), '#/org/guthaben')
    })

    await t.test('loading keeps room for the amount and does not say a number', async () => {
      balance = { source: 'wallet', availableCents: 1000 } as HeaderBalance['balance']
      await show()
      await amount.getByText('10,00').waitFor()
      balance = 'slow'
      await show()
      await title('Guthaben')
      assert.equal(await amount.innerText(), '')
      assert.ok(((await amount.boundingBox())?.width ?? 0) > 40)
      slow.resolve()
    })

    await t.test('without billing access nothing shows and nothing is asked', async () => {
      const before = reads
      await show({ billing: false })
      assert.equal(await header.count(), 0)
      assert.equal(reads, before)
    })

    await t.test('hiding leaves the icon and stops asking', async () => {
      balance = { source: 'supplier', amountUsd: '48.139', eurPerUsd: '0.92', checkedAt }
      await show()
      await amount.getByText('44,28').waitFor()
      const toggle = page.getByRole('checkbox', { name: 'Guthaben im Kopf anzeigen' })
      assert.ok(await toggle.isChecked())
      await toggle.click()
      await page.getByText('Gespeichert.', { exact: true }).waitFor()
      await title('Guthaben')
      assert.equal(await amount.count(), 0)
      assert.ok(!(await toggle.isChecked()))
      const before = reads
      await show()
      await title('Guthaben')
      assert.equal(reads, before)
      assert.doesNotMatch(await page.locator('header.top').innerHTML(), /44,28|48,13|USD/)
      await page.getByRole('checkbox', { name: 'Guthaben im Kopf anzeigen' }).click()
      await amount.getByText('44,28').waitFor()
      assert.deepEqual(saved, [
        { action: 'headerBalance', visible: false },
        { action: 'headerBalance', visible: true },
      ])
    })

    await t.test('narrow, dark and English', async () => {
      balance = { source: 'supplier', amountUsd: '1048.139', eurPerUsd: '0.92', checkedAt }
      for (const [theme, locale] of [
        ['light', 'de'],
        ['dark', 'en'],
      ] as const) {
        await wide()
        await show({ theme, locale })
        await amount.getByText(locale === 'de' ? '964,28' : '964.28').waitFor()
        for (const width of [1440, 768, 375]) {
          await page.setViewportSize({ width, height: 900 })
          await verifyLayout(page, 'header balance ' + width)
          assert.equal(await amount.isVisible(), width > 560)
          assert.ok(await header.locator('svg').isVisible())
          // A phone leaves the amount to the accessible name.
          assert.match((await header.getAttribute('title')) ?? '', /1[.,]048[.,]13/)
          await page.screenshot({
            path: '.agent-work/staging/browser/header-balance-' + theme + '-' + width + '.png',
          })
        }
        // This helper opens its page without a context of its own.
        const { violations } = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .setLegacyMode()
          .analyze()
        assert.deepEqual(
          violations.map((v) => [v.id, ...v.nodes.map((n) => n.target.join())]),
          [],
        )
      }
    })

    await t.test('a phone keeps the header on one line with every entry', async () => {
      balance = { source: 'wallet', availableCents: 1234567890 } as HeaderBalance['balance']
      const name = 'Hausverwaltung Alt-Treptow und Partner Gesellschaft'
      for (const several of [false, true]) {
        await wide()
        await show({ name, full: true, several })
        await amount.getByText('12.345.678,90').waitFor()
        await page.setViewportSize({ width: 375, height: 812 })
        const top = page.locator('header.top')
        const lines = await top.locator('.utilities > *:visible').evaluateAll((items) =>
          items.map((item) => {
            const { top, bottom } = item.getBoundingClientRect()
            return Math.round((top + bottom) / 2)
          }),
        )
        assert.ok(Math.max(...lines) - Math.min(...lines) <= 3, lines.join(' '))
        assert.ok(((await top.boundingBox())?.height ?? 99) <= 60)
        // With several organizations the page lies below one of them.
        for (const entry of ['Zurück zu ' + (several ? name : 'Dashboard'), 'Betreiber', 'Werkzeuge']) {
          const link = top.getByRole('link', { name: entry, exact: true })
          assert.ok(((await link.boundingBox())?.width ?? 0) >= 24, entry)
        }
        const account = top.getByRole('button', { name: /^Konto · / })
        assert.ok(((await account.boundingBox())?.width ?? 0) >= 24, 'Konto')
        // The title still says something, and nothing lies on top of its neighbour.
        const spans = await top
          .locator('a:visible, button:visible, select:visible, h1')
          .evaluateAll((items) =>
            items.map((item) => {
              const { left, right } = item.getBoundingClientRect()
              return [Math.round(left), Math.round(right)] as const
            }),
          )
        for (const [index, [left]] of spans.entries())
          assert.ok(!index || left >= (spans[index - 1]?.[1] ?? 0), JSON.stringify(spans))
        const legible = async (part: Locator) => ((await part.boundingBox())?.width ?? 0) >= 70
        assert.ok(await legible(top.getByRole('heading', { level: 1 })), JSON.stringify(spans))
        // The organization is an icon with its name, several are a choice.
        if (several) assert.ok(await legible(top.getByRole('combobox')), JSON.stringify(spans))
        else await top.getByRole('link', { name, exact: true }).waitFor()
        await verifyLayout(page, 'full header at 375')
        await page.screenshot({
          path: '.agent-work/staging/browser/header-phone-' + (several ? 'several' : 'one') + '.png',
        })
      }
    })
  })
})
