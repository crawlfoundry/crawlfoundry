import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordOrder } from '@crawlfoundry/contracts/keyword-orders'
import { accessibility, verifyLayout } from './checks.ts'
import { open, shot, theme } from './ranking-fixture.ts'

declare global {
  interface Window {
    headFrames: { seen: Record<string, string>; steps: string[] }
  }
}

// Every painted frame of the page head: where each control stands and what the measuring button
// says. Two places of one control are a jump.
async function record(page: Awaited<ReturnType<typeof open>>['p']['page']) {
  await page.addInitScript(() => {
    const seen: Record<string, string> = {}
    const steps: string[] = []
    window.headFrames = { seen, steps }
    const tick = () => {
      const row = document.querySelector('main .page-actions')
      const parts = row
        ? [...row.querySelectorAll('.segment, .period-picker, .btn')].filter(
            (part) => !part.closest('dialog, [popover]') && part.getBoundingClientRect().width,
          )
        : []
      if (parts.length && document.fonts.status === 'loaded') {
        const places = parts
          .map((part) => part.getBoundingClientRect())
          .map(({ x, y, width, height }) => [x, y + scrollY, width, height].map(Math.round).join(' '))
          .join(' | ')
        const measuring = row?.querySelector<HTMLElement>('.btn.noted')
        const step = (measuring?.innerText ?? '') + (measuring?.querySelector('.spin') ? ' …' : '')
        seen[places] ??= step
        if (steps.at(-1) !== step) steps.push(step)
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const places = new Map<string, string>()
  return {
    async collect(what: string) {
      const { seen, steps } = await page.evaluate(() => window.headFrames)
      for (const [place, step] of Object.entries(seen)) places.set(place, what + ': ' + step)
      return steps
    },
    places,
  }
}

await test('the head of the rankings stands still through every state of measuring', async () => {
  const { p: opened, ranks, terms, base, main } = await open()
  await using p = opened
  const { page } = p
  const frames = await record(page)
  // Every answer takes its time, the price the longest.
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const slow = async (glob: string, ms: number) =>
    page.route(glob, async (route) => {
      await wait(ms)
      await route.fallback().catch(() => undefined)
    })
  await slow('**/rankings/summary', 250)
  await slow('**/keywords/orders', 500)
  await slow('**/rankings/measure/price', 700)
  const button = main.locator('.page-actions .btn.noted')
  const says = (text: string | RegExp) => button.filter({ hasText: text }).waitFor()
  const again = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))

  // Loading, ready, then the price.
  await page.goto(base)
  await says('37,20')
  // A price has to stand for a moment before it can be bought.
  await button.click({ trial: true })
  const steps = await frames.collect('ready')
  // The wheel never turned, because nothing was running.
  assert.ok(!steps.some((step) => step.includes('…')), steps.join(' / '))
  await page.waitForTimeout(300)
  await shot(page, 'head-ready-light', false)

  // A measurement counts up, survives a failed look at it, and ends.
  const first = terms.order(randomUUID(), 50, 'waiting')
  terms.fake.orders = [first]
  await page.reload()
  await says('0 / 50')
  terms.fake.orders = [{ ...first, measured: 20 }]
  await again()
  await says('20 / 50')
  await page.route('**/keywords/orders', (route) => route.abort(), { times: 1 })
  const lost = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/orders'))
  await again()
  await lost
  await wait(200)
  assert.equal((await button.innerText()).trim(), '20 / 50')
  // One of two orders ends first. What it brought stays counted.
  const second = KeywordOrder.parse({
    ...terms.order(randomUUID(), 50, 'running'),
    measured: 10,
  })
  const ended = KeywordOrder.parse({
    ...first,
    state: 'completed',
    delivered: 50,
    finishedAt: first.createdAt + 1000,
  })
  terms.fake.orders = [ended, second]
  await again()
  await says(/^60\s%$/)
  await shot(page, 'head-running-light', false)
  terms.fake.orders = [terms.order(randomUUID(), 50, 'partial', 40)]
  await again()
  await says(/^10$/)
  terms.fake.orders = Array.from({ length: 12 }, () => terms.order(randomUUID(), 100, 'running'))
  const counted = await frames.collect('running')
  // It never fell back between two answers.
  assert.deepEqual(
    counted.map((step) => step.replace(/\s/g, '')).filter((step) => step.endsWith('…')),
    ['0/50…', '20/50…', '60%…'],
    counted.join(' | '),
  )
  await page.reload()
  await says(/^0\s%$/)
  await frames.collect('large')
  terms.fake.orders = []

  // Failures: the price, then the orders. The button stays where it is.
  await page.route('**/rankings/measure/price', (route) => route.abort())
  await page.reload()
  await says('–')
  await frames.collect('no price')
  await page.unroute('**/rankings/measure/price')
  await page.route('**/keywords/orders', (route) => route.abort())
  await page.reload()
  await main.locator('.page-head').getByRole('alert').waitFor()
  await says('–')
  await frames.collect('no orders')
  await page.unroute('**/keywords/orders')

  // Without market data, and with a price of four digits.
  terms.fake.enabled = false
  await page.reload()
  await main.getByRole('button', { name: 'Marktdaten einrichten' }).waitFor()
  await frames.collect('no market data')
  terms.fake.enabled = true
  ranks.fake.maximumCents = 179_920
  await page.reload()
  await says(/1\.800\s€$/)
  await frames.collect('large price')
  ranks.fake.maximumCents = undefined

  // Another tab and the other device keep the row as well.
  await page.reload()
  await says('37,20')
  await main.getByRole('button', { name: 'Mobil', exact: true }).click()
  await page.waitForURL(/device=mobile/)
  await wait(1500)
  await says('37,20')
  await frames.collect('device')
  assert.equal(frames.places.size, 1, JSON.stringify([...frames.places], null, 1))

  for (const dark of [false, true]) {
    await theme(page, dark)
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'head ' + width)
      await shot(page, ['head', width, dark ? 'dark' : 'light'].join('-'), false)
    }
  }
  p.clean()
})

for (const [device, other] of [
  ['mobile', 'desktop'],
  ['desktop', 'mobile'],
] as const)
  await test('a device without keywords takes over those of the other one: ' + device, async () => {
    const { p: opened, ranks, terms, base, main } = await open()
    await using p = opened
    const { page } = p
    const name = device === 'mobile' ? 'Mobil' : 'Desktop'
    ranks.fake.only = other
    ranks.fake.total = 12
    await page.goto(base)
    const start = main.getByRole('button', { name: 'Keywords für ' + name + ' beobachten' })
    // The device with keywords opens first, the empty one on request.
    await main.locator('.rk-history svg').first().waitFor()
    await main.getByRole('button', { name, exact: true }).click()
    await main.getByText('Auf diesem Gerät wird kein Keyword beobachtet').waitFor()
    await start.waitFor()
    for (const width of [1024, 768, 375, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'device without keywords ' + width)
      await shot(page, ['device-empty', device, width].join('-'), false)
    }
    const dialog = page.getByRole('dialog', { name: 'Keywords für ' + name + ' beobachten' })
    const chosen = dialog.locator('.rk-add-facts div').filter({ hasText: 'Ausgewählt' }).locator('dd')
    const count = async (n: number) => chosen.filter({ hasText: new RegExp('^' + n + '$') }).waitFor()
    const fits = async (step: string) => {
      for (const [width, height] of [
        [1440, 900],
        [1280, 720],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height })
        const over = await dialog.evaluate((window) =>
          [window, ...window.querySelectorAll('.dialog-content, .step-stage')].map(
            (part) => part.scrollHeight - part.clientHeight,
          ),
        )
        assert.ok(Math.max(...over) <= 1, [step, width, height, ...over].join(' '))
        await shot(page, ['device', device, step, width].join('-'), false)
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }

    // All of them are chosen. One is left out, then everything is saved and measured.
    await start.click()
    await count(12)
    const row = dialog.locator('.rk-add-list li:not(.rk-add-head)').first().getByRole('checkbox')
    assert.equal(await row.isChecked(), true)
    await row.uncheck()
    await count(11)
    await accessibility(page, 'dialog[open]')
    await fits('all')
    await theme(page, true)
    await shot(page, 'device-' + device + '-all-dark', false)
    await theme(page, false)

    // A list, a tag or single ones.
    const by = (label: string) => dialog.getByRole('button', { name: label, exact: true }).click()
    await by('Liste')
    await dialog.getByText('Nach der Wahl stehen hier die Keywords der Liste').waitFor()
    assert.equal(await dialog.getByRole('button', { name: 'Weiter' }).isDisabled(), true)
    await dialog.getByRole('combobox', { name: 'Liste' }).selectOption({ label: 'Kern' })
    await count(3)
    await fits('list')
    await by('Tag')
    await dialog.getByRole('combobox', { name: 'Tag' }).selectOption('Frühling')
    await count(12)
    assert.equal(terms.fake.searches.at(-1)?.tag, 'Frühling')
    await by('Einzelne')
    await count(0)
    await dialog.getByRole('searchbox', { name: 'Keyword suchen' }).fill('rosen')
    await dialog.locator('.rk-add-list li:not(.rk-add-head)').nth(1).getByRole('checkbox').check()
    await count(1)
    await by('Alle')
    await count(12)
    // A click beside the window drops nothing.
    await page.mouse.click(5, 5)
    await count(12)

    await dialog.getByRole('button', { name: 'Weiter' }).click()
    await dialog.getByText('12 Keywords speichern und messen').waitFor()
    const buy = dialog.getByRole('button', { name: /^Messen · \d+,\d\d\s€$/ })
    await buy.waitFor()
    await fits('price')
    assert.equal(terms.fake.bulk.length, 0)
    ranks.fake.only = undefined
    await buy.click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(terms.fake.bulk.at(-1), {
      selection: {
        kind: 'filter',
        filter: { device: other, tracked: true },
        expectedCount: 12,
        except: [],
      },
      change: { type: 'watchOn', device },
    })
    await page.getByText(/^Messung gestartet · 12 Keywords/).waitFor()
    assert.equal(terms.fake.confirmed.length, 1)
    p.clean()
  })
