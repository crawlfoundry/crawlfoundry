import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { open } from './ranking-fixture.ts'

await test('ranking purchases need the displayed preview or explicit confirmation', async (suite) => {
  const { p: session, ranks, terms, base, main, table } = await open()
  await using p = session
  const { page } = p
  const headers: (string | undefined)[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/keywords/orders'))
      headers.push(request.headers()['x-crawl-quiet-cents'])
  })
  ranks.fake.total = 2
  const checks = table.locator('tbody input[type=checkbox]')
  const actions = main.getByRole('region', { name: 'Auswahl' })
  const start = actions.getByRole('button', { name: /^Messen/ })
  const dialog = page.getByRole('dialog', { name: 'Rankings messen' })
  const add = page.getByRole('dialog', { name: 'Keywords hinzufügen' })
  async function one(operator = false) {
    terms.fake.operator = operator
    terms.fake.changeQuote = undefined
    await page.goto(base + '?view=keywords')
    await checks.first().check()
    await actions
      .getByRole('button', { name: operator ? /^Messen\s*ca\. 0,01\s€$/ : /^Messen\s*0,03 €$/ })
      .waitFor()
  }
  async function outcome(button = start) {
    const result = Promise.race([
      page
        .waitForResponse(
          (response) =>
            response.request().method() === 'POST' && response.url().endsWith('/keywords/orders'),
        )
        .then(() => 'order'),
      dialog.waitFor().then(() => 'review'),
      page
        .locator('.notice[role=alert]')
        .first()
        .waitFor()
        .then(() => 'refused'),
    ])
    await button.click()
    return result
  }

  await suite.test('a pending preview never displays or approves the prior selection', async () => {
    await one()
    const resume = Promise.withResolvers<void>()
    const pending = page.waitForRequest('**/rankings/measure/price')
    ranks.fake.beforePrice = () => resume.promise
    try {
      await checks.nth(1).check()
      await pending
      const oldPrice = (await start.innerText()).includes('0,03')
      assert.deepEqual({ oldPrice, result: await outcome() }, { oldPrice: false, result: 'review' })
      await dialog.getByRole('button', { name: 'Für höchstens 0,06 € messen' }).waitFor()
    } finally {
      ranks.fake.beforePrice = undefined
      const resumed = page.waitForResponse('**/rankings/measure/price')
      resume.resolve()
      await resumed
    }
  })

  await suite.test(
    'a new quote below the quiet limit still needs approval if the price changed',
    async () => {
      await one()
      terms.fake.changeQuote = (q) => KeywordQuote.parse({ ...q, maximumCents: 4 })
      const before = terms.fake.confirmed.length
      assert.equal(await outcome(), 'review')
      assert.equal(terms.fake.confirmed.length, before)
      await dialog.getByRole('button', { name: 'Für höchstens 0,04 € messen' }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(terms.fake.confirmed.at(-1)?.body.maximumCents, 4)
      assert.equal(headers.at(-1), undefined)
    },
  )

  await suite.test('the preview lists the item, the payer and the remaining balance', async () => {
    await one()
    terms.fake.changeQuote = (q) =>
      KeywordQuote.parse({
        ...q,
        maximumCents: 4,
        breakdown: { request: '0', lookup: '0.0331' },
        availability: {
          checkedAt: Date.now(),
          availableCents: 4820,
          giftCents: 0,
          reason: null,
        },
      })
    assert.equal(await outcome(), 'review')
    const facts = (await dialog.innerText()).replace(/\s+/g, ' ')
    for (const text of [
      'Messung · 1 zu 33,10 € je 1.000',
      '0,04 €',
      'höchstens',
      'Guthaben von',
      '48,20 €',
    ])
      assert.ok(facts.includes(text), text)
    assert.ok(!facts.includes('USD'))
  })

  await suite.test('a balance that is too low offers the top-up and never the purchase', async () => {
    await one()
    terms.fake.changeQuote = (q) =>
      KeywordQuote.parse({
        ...q,
        availability: {
          checkedAt: Date.now(),
          availableCents: 1,
          giftCents: 0,
          reason: 'balance',
        },
      })
    assert.equal(await outcome(), 'review')
    await dialog.getByRole('button', { name: 'Guthaben aufladen' }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: /messen$/ }).count(), 0)
  })

  await suite.test('an expired price has to be calculated again before it can be bought', async () => {
    await one()
    const before = terms.fake.confirmed.length
    terms.fake.changeQuote = (q) =>
      KeywordQuote.parse({ ...q, maximumCents: 4, expiresAt: Date.now() - 1000 })
    assert.equal(await outcome(), 'review')
    const renew = dialog.getByRole('button', { name: 'Preis neu berechnen' })
    await renew.waitFor()
    await dialog.getByText('abgelaufen').waitFor()
    terms.fake.changeQuote = (q) => KeywordQuote.parse({ ...q, maximumCents: 5 })
    await renew.click()
    await dialog.getByRole('button', { name: 'Für höchstens 0,05 € messen' }).waitFor()
    assert.equal(terms.fake.confirmed.length, before)
    terms.fake.changeQuote = undefined
  })

  await suite.test('a matching small price still orders directly', async () => {
    await one()
    assert.equal(await outcome(), 'order')
    assert.equal(headers.at(-1), '3')
  })

  await suite.test(
    'different USD amounts need confirmation even at the same rounded EUR price',
    async () => {
      await one(true)
      terms.fake.changeQuote = (q) => ({ ...q, externalUsd: '0.003' })
      assert.equal(await outcome(), 'review')
      await dialog.getByRole('button', { name: /^Für ca\. 0,01\s€ messen$/ }).waitFor()
      await one(true)
      assert.equal(await outcome(), 'order')
      assert.equal(terms.fake.confirmed.at(-1)?.body.externalUsd, '0.002')
      assert.equal(headers.at(-1), '1')
    },
  )

  await suite.test('a different organization, revision or simulation cannot be approved', async () => {
    const before = terms.fake.confirmed.length
    for (const change of [{ organizationId: randomUUID() }, { simulated: true }, { revision: true }]) {
      await one()
      terms.fake.changeQuote = (q) =>
        KeywordQuote.parse(
          'revision' in change
            ? { ...q, items: q.items.map((row) => ({ ...row, version: row.version + 1 })) }
            : { ...q, ...change },
        )
      assert.equal(await outcome(), 'refused')
    }
    assert.equal(terms.fake.confirmed.length, before)
  })

  await suite.test('a priced query and a Top 10 count both bind to the matching order', async () => {
    terms.fake.changeQuote = undefined
    await page.goto(base)
    const head = main.getByRole('button', { name: /^Messen\s*0,06\s€$/ })
    assert.equal(await outcome(head), 'order')
    assert.equal(terms.fake.confirmed.at(-1)?.body.maximumCents, 6)
    await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
    await add.getByRole('textbox', { name: /Keywords, eines je Zeile/ }).fill('rosen rot\nrosen weiß')
    await add.getByRole('button', { name: 'Weiter' }).click()
    const submit = add.getByRole('button', { name: 'Messen · 0,02 €' })
    assert.equal(await outcome(submit), 'order')
    assert.equal(terms.fake.confirmed.at(-1)?.body.maximumCents, 2)
    // The click agreed to the shown maximum. It is no purchase without asking.
    assert.equal(headers.at(-1), undefined)
  })

  // The window for new keywords: one click saves and buys, never above the amount on its button.
  async function priced(count: number) {
    terms.fake.changeQuote = undefined
    await page.goto(base)
    await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
    await add
      .getByRole('textbox', { name: /Keywords, eines je Zeile/ })
      .fill(Array.from({ length: count }, (_, i) => 'Beet ' + i).join('\n'))
    await add.getByRole('button', { name: 'Weiter' }).click()
    return add.getByRole('button', { name: /^Messen/ })
  }

  await suite.test('saving changes the website, the purchase of that click goes on', async () => {
    const admin = new Client({ connectionString: p.site.urls.migrate })
    await admin.connect()
    try {
      const submit = await priced(12)
      await add.getByRole('button', { name: 'Messen · 0,12 €' }).waitFor()
      const before = terms.fake.confirmed.length
      const saved = terms.fake.imported.length
      await page.route('**/rankings/measure/quotes', async (route) => {
        const seen = page.waitForResponse('**/api/v1/dashboard')
        await admin.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [p.site.fixture.a])
        await admin.query("SELECT pg_notify('cf_changes','')")
        await (await seen).finished()
        await route.fallback()
      })
      assert.equal(await outcome(submit), 'order')
      await page
        .locator('.kd-toast, [role=status]')
        .getByText(/Messung gestartet · 12 Keywords/)
        .waitFor()
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(terms.fake.imported.length, saved + 1)
      assert.deepEqual(
        terms.fake.confirmed.slice(before).map((entry) => entry.body.maximumCents),
        [12],
      )
    } finally {
      await page.unroute('**/rankings/measure/quotes')
      await admin.end()
    }
  })

  await suite.test('an offer above the agreed maximum asks again, one below it does not', async () => {
    let submit = await priced(3)
    const before = terms.fake.confirmed.length
    terms.fake.changeQuote = (q) => KeywordQuote.parse({ ...q, maximumCents: 4 })
    assert.equal(await outcome(submit), 'review')
    await dialog.getByText(/Der Preis hat sich geändert/).waitFor()
    assert.equal(terms.fake.confirmed.length, before)
    await dialog.getByRole('button', { name: 'Für höchstens 0,04 € messen' }).click()
    await dialog.waitFor({ state: 'hidden' })
    submit = await priced(3)
    terms.fake.changeQuote = (q) => KeywordQuote.parse({ ...q, maximumCents: 2 })
    assert.equal(await outcome(submit), 'order')
    assert.deepEqual(
      terms.fake.confirmed.slice(before).map((entry) => entry.body.maximumCents),
      [4, 2],
    )
  })

  await suite.test('a lost answer repeats the same order, never a second one', async () => {
    const submit = await priced(3)
    const sent: { id: unknown; key: string | undefined }[] = []
    await page.route('**/keywords/orders', async (route) => {
      const request = route.request()
      if (request.method() !== 'POST') return route.fallback()
      const { id } = request.postDataJSON() as { id: unknown }
      sent.push({ id, key: request.headers()['idempotency-key'] })
      return sent.length === 1 ? route.abort() : route.fallback()
    })
    try {
      await submit.click()
      await dialog.getByText(/Bestätigung konnte nicht geprüft/).waitFor()
      await dialog.getByRole('button', { name: 'Für höchstens 0,03 € messen' }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(sent.length, 2)
      assert.deepEqual(sent[0], sent[1])
    } finally {
      await page.unroute('**/keywords/orders')
    }
  })

  await suite.test('without a price or a balance only saving is possible', async () => {
    await page.route('**/rankings/measure/price', (route) =>
      (route.request().postDataJSON() as { count?: number }).count ? route.abort() : route.fallback(),
    )
    const submit = await priced(3)
    await add.getByRole('alert').getByRole('button', { name: 'Erneut versuchen' }).waitFor()
    assert.equal(await submit.isDisabled(), true)
    await page.unroute('**/rankings/measure/price')
    ranks.fake.balance = 2
    await add.getByRole('alert').getByRole('button', { name: 'Erneut versuchen' }).click()
    await add.getByText('Aktuell verfügbar').waitFor()
    await add
      .locator('.notice')
      .getByText(/0,02\s€/)
      .waitFor()
    assert.equal(await submit.isDisabled(), true)
    const before = [terms.fake.quotes.length, terms.fake.imported.length]
    await add.getByRole('button', { name: 'Nur speichern' }).click()
    await add.waitFor({ state: 'detached' })
    assert.deepEqual([terms.fake.quotes.length, terms.fake.imported.length], [before[0], before[1]! + 1])
    ranks.fake.balance = 100000
  })

  await suite.test(
    'adding 21 terms waits for submission only, then buys while the first runs',
    async () => {
      const before = terms.fake.confirmed.length
      const release = Promise.withResolvers<void>()
      await page.goto(base)
      await page.route('**/keywords/orders', async (route) => {
        if (route.request().method() === 'POST') await release.promise
        await route.fallback()
      })
      try {
        const first = page.waitForRequest(
          (req) => req.method() === 'POST' && req.url().endsWith('/keywords/orders'),
        )
        await main.getByRole('button', { name: /^Messen\s*0,06\s€/ }).click()
        const { id } = (await first).postDataJSON() as { id: string }
        terms.fake.orders = [terms.order(id, 2, 'waiting')]
        await main
          .locator('.page-actions')
          .getByRole('button', { name: 'Keywords', exact: true })
          .click()
        await add
          .getByRole('textbox', { name: /Keywords, eines je Zeile/ })
          .fill(Array.from({ length: 21 }, (_, i) => 'Blume ' + i).join('\n'))
        await add.getByRole('button', { name: 'Weiter' }).click()
        const submit = add.getByRole('button', {
          name: /^Messen · 0,21\s€$/,
        })
        await add.getByText(/Die vorige Messung startet noch/).waitFor()
        await submit.waitFor()
        assert.equal(await submit.isDisabled(), true)
        const trackOnly = add.getByRole('button', { name: 'Nur speichern' })
        assert.equal(await trackOnly.isEnabled(), true)
        release.resolve()
        assert.equal(await outcome(submit), 'order')
        await add.waitFor({ state: 'detached' })
        await page.getByText(/Messung gestartet · 21 Keywords · höchstens 0,21\s€/).waitFor()
        const accepted = terms.fake.confirmed.slice(before)
        assert.deepEqual(
          accepted.map((entry) => entry.body.maximumCents),
          [6, 21],
        )
        assert.notEqual(accepted[0]?.key, accepted[1]?.key)
      } finally {
        release.resolve()
        terms.fake.orders = []
        await page.unroute('**/keywords/orders')
      }
    },
  )

  await suite.test('all chunks must agree before the first order can start', async () => {
    ranks.fake.total = 101
    const before = terms.fake.confirmed.length
    const head = main.getByRole('button', { name: /^Messen\s*3,03\s€$/ })
    terms.fake.changeQuote = (q) => (q.items.length === 1 ? { ...q, priceVersion: 2 } : q)
    await page.goto(base)
    assert.equal(await outcome(head), 'refused')
    assert.equal(terms.fake.confirmed.length, before)
    terms.fake.changeQuote = undefined
    await page.goto(base)
    assert.equal(await outcome(head), 'review')
    await dialog.getByRole('button', { name: 'Für höchstens 3,03 € messen' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(
      terms.fake.confirmed.slice(before).map((entry) => entry.body.maximumCents),
      [300, 3],
    )
    // Both orders carry the key of the one confirmation.
    assert.equal(new Set(terms.fake.confirmed.slice(before).map((entry) => entry.key)).size, 1)
  })
  await suite.test(
    'a refusal in between keeps what was accepted and prices the rest again',
    async () => {
      const before = terms.fake.confirmed.length
      terms.fake.refuseFrom = 1
      await page.goto(base)
      assert.equal(await outcome(main.getByRole('button', { name: /^Messen\s*3,03\s€$/ })), 'review')
      await dialog.getByRole('button', { name: 'Für höchstens 3,03 € messen' }).click()
      await dialog.getByText(/^1 von 2 Aufträgen sind angenommen/).waitFor()
      assert.equal(terms.fake.confirmed.length, before + 1)
      const priced = page.waitForRequest('**/rankings/measure/quotes')
      await dialog.getByRole('button', { name: 'Rest neu prüfen' }).click()
      await priced
      await dialog.getByRole('button', { name: 'Für höchstens 3,03 € messen' }).waitFor()
      terms.fake.refuseFrom = undefined
      await page.keyboard.press('Escape')
    },
  )
  await suite.test(
    'permission arriving after the click cannot authorize a quiet ranking order',
    async () => {
      const account = Promise.withResolvers<void>()
      const quote = Promise.withResolvers<void>()
      await page.route('**/api/v1/account', async (route) => {
        await account.promise
        await route.fallback()
      })
      await page.route('**/keywords/quotes', async (route) => {
        await quote.promise
        await route.fallback()
      })
      try {
        await one()
        const requested = page.waitForRequest('**/keywords/quotes')
        const result = outcome()
        await requested
        const loaded = page.waitForResponse('**/api/v1/account')
        account.resolve()
        await (await loaded).finished()
        quote.resolve()
        assert.equal(await result, 'review')
      } finally {
        account.resolve()
        quote.resolve()
        await page.unroute('**/api/v1/account')
        await page.unroute('**/keywords/quotes')
      }
    },
  )
  for (const issue of ['conflict', 'network'])
    await suite.test(issue + ' between ranking orders leaves only the last part to review', async () => {
      ranks.fake.total = 101
      terms.fake.operator = false
      const offset = headers.length
      const release = await page.locator('meta[name=cf-release]').getAttribute('content')
      assert.ok(release)
      await page.route('**/api/v1/account', async (route) => {
        const response = await route.fetch()
        const data = (await response.json()) as object
        await route.fulfill({ response, json: { ...data, purchases: { quiet: true, limitCents: 500 } } })
      })
      let refused: { id: string; key: string | undefined } | undefined
      await page.route('**/keywords/orders', (route) => {
        const request = route.request()
        if (request.method() !== 'POST' || headers.length !== offset + 2) return route.fallback()
        refused = {
          id: (request.postDataJSON() as { id: string }).id,
          key: request.headers()['idempotency-key'],
        }
        if (issue === 'network') return route.abort()
        return route.fulfill({
          status: 409,
          headers: { 'X-Crawl-Release': release },
          json: { error: 'conflict', requestId: randomUUID() },
        })
      })
      const loaded = page.waitForResponse('**/api/v1/account')
      await page.goto(base)
      await (await loaded).finished()
      await main.getByRole('button', { name: /^Messen\s*3,03\s€$/ }).click()
      const confirm = dialog.getByRole('button', { name: 'Für höchstens 0,03 € messen' })
      await confirm.waitFor()
      if (issue === 'network') await dialog.getByText(/Bestätigung konnte nicht geprüft/).waitFor()
      assert.deepEqual(headers.slice(offset), ['303', '303'])
      await dialog.getByText('Ein Keyword jetzt messen').waitFor()
      await confirm.click()
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual(headers.slice(offset), ['303', '303', undefined])
      assert.ok(refused?.key)
      assert.equal(terms.fake.confirmed.at(-1)?.body.id, refused.id)
      assert.equal(terms.fake.confirmed.at(-1)?.key, refused.key)
      await page.unroute('**/api/v1/account')
      await page.unroute('**/keywords/orders')
    })
})
