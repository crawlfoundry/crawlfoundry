import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildDisplays } from '../../apps/web/displays.mjs'
import type { FrameLocator, Locator, Page } from 'playwright'
import { refusal, showDisplay, toolResult, type Sample, type Shown } from '../displays.ts'
import { bought, cases as purchases, frame as frameData, plan, preview } from '../displays/purchase.ts'
import { cases as keywords, answers, chances, rows, short } from '../displays/keywords.ts'
import { gridId } from '../displays/local.ts'
import { cases as pages } from '../displays/page.ts'
import { branded } from '../displays/report.ts'
import { benchmarkId, lookupId } from '../displays/serp.ts'
import { launch } from './browser.ts'
import { accessibility } from './checks.ts'

const built = await buildDisplays()
const htmlOf = (name: string) => built.find((entry) => entry.name === name)?.html ?? assert.fail(name)
const callsOf = (name: string) => built.find((entry) => entry.name === name)?.calls ?? []
const allowed = (name: string, tool: string, calls = callsOf(name)) => ({
  'crawl-foundry/display': {
    tool,
    calls: Object.fromEntries([tool, ...calls].map((called) => [called, 'site'])),
  },
})
const samplesOf = async (name: string) => {
  const url = new URL(`../displays/${name}.ts`, import.meta.url)
  return Object.entries(((await import(url.href)) as { cases: Record<string, Sample> }).cases)
}
const show = (
  browser: Awaited<ReturnType<typeof launch>>,
  name: string,
  sample: Sample,
  more: Partial<Shown> = {},
) =>
  showDisplay(browser, {
    html: htmlOf(name),
    tool: sample.tool,
    input: sample.input ?? {},
    result: toolResult(sample.answered, allowed(name, sample.tool)),
    ...more,
  })
// Selectors of the shared stylesheets the build left out of a page, see rules() in displays.mjs.
const styles = ['charts', 'display']
  .map((name) =>
    readFileSync(new URL(`../../apps/web/src/display/${name}.css`, import.meta.url), 'utf8'),
  )
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')
const selectors = [...styles.matchAll(/([^{}]+)\{/g)]
  .flatMap(([, head = '']) => (head.includes('@') ? [] : head.split(/,(?![^(]*\))/)))
  .map((selector) => selector.replace(/::?(before|after|marker|first-letter)/g, '').trim())
const leftOut = (html: string) => {
  const [, style = ''] = /<style>([\s\S]*?)<\/style>/.exec(html) ?? []
  const kept = new Set([...style.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name))
  return selectors.filter((selector) =>
    [...selector.matchAll(/\.([a-z][\w-]*)/g)].some(([, name]) => !kept.has(name)),
  )
}
// Every free text of an answer becomes an attack. Names, addresses and dates of the
// protocol stay, so that the display still finds its way through the answer.
const attack = `<img src=x onerror="document.title='broken'"><script>document.title='broken'</script><b>`
const poisoned = (value: unknown): unknown => {
  if (typeof value === 'string')
    return /^[\w.:-]*$/.test(value) || /^https:\/\/app\.example\//.test(value) ? value : value + attack
  if (Array.isArray(value)) return value.map(poisoned)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, poisoned(entry)]))
  return value
}
const settled = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
// Calls a display makes by itself, a moment after it was drawn.
async function expectCalls({ calls }: Shows['seen'], count: number) {
  for (let turn = 0; calls.length < count && turn < 100; turn++)
    await new Promise((done) => setTimeout(done, 20))
  assert.equal(calls.length, count)
}
type Shows = Awaited<ReturnType<typeof showDisplay>>

await test('displays inside a chat program', async (suite) => {
  const browser = await launch()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => browser.close())
  for (const { name } of built)
    await suite.test(`${name} fits, reads in both languages and shows attacks as text`, async () => {
      for (const [title, sample] of await samplesOf(name))
        for (const [width, theme, locale, answered] of [
          [320, 'light', 'en-US', sample.answered],
          [800, 'dark', 'de-DE', poisoned(sample.answered) as object],
        ] as const) {
          const place = `${name} ${title} ${width}`
          const { page, frame, seen, close } = await show(
            browser,
            name,
            { ...sample, answered },
            {
              width,
              theme,
              locale,
            },
          )
          await settled(page)
          const inside = page.frames()[1] ?? assert.fail(place)
          const { overflow, text, foreign, unstyled } = await inside.evaluate(
            (left) => ({
              unstyled: left.filter((selector) => document.querySelector(selector)),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              text: document.body.innerText,
              foreign: document.querySelectorAll('main :is(img, script, iframe, a, form, object, style)')
                .length,
            }),
            leftOut(htmlOf(name)),
          )
          assert.deepEqual(unstyled, [], place)
          assert.ok(overflow <= 0, `${place} is ${overflow} px too wide`)
          assert.equal(foreign, 0, place)
          assert.doesNotMatch(text, /\{\w+[,}]|undefined|NaN|\[object/, place)
          assert.equal(await inside.title(), 'Crawl Foundry', place)
          assert.deepEqual([seen.problems, seen.requests, seen.calls], [[], [], []], place)
          assert.equal(await frame.locator('h1').count(), 1, place)
          if (width === 800) await accessibility(inside)
          await close()
        }
    })
  await suite.test('a purchase needs the button with its amount and is confirmed once', async () => {
    const { frame, seen, close } = await show(browser, 'purchase', purchases.bereit, {
      answer: () =>
        toolResult({
          ...purchases.beleg.answered,
          data: { ...bought, state: 'delivered', chargedCents: 4 },
        }),
    })
    const buy = frame.getByRole('button', { name: 'Für höchstens 0,05 € kaufen' })
    await buy.click()
    await frame.getByRole('heading', { name: '0,04 € abgebucht' }).waitFor()
    assert.deepEqual(seen.calls, [
      {
        tool: 'purchases_confirm',
        input: { previewId: preview.previewId, site: purchases.bereit.answered.site?.id },
      },
    ])
    assert.equal(await buy.count(), 0)
    assert.match(seen.told.join(), /Do not confirm it again/)
    await close()
  })
  await suite.test(
    'a preview names new keywords and the reason for approval before any purchase',
    async () => {
      const { frame, seen, close } = await show(browser, 'purchase', {
        ...purchases.freigabe,
        answered: {
          ...frameData,
          data: {
            ...preview,
            state: 'needs_approval',
            reason: 'per_purchase',
            budget: { ...preview.budget, perPurchaseCents: 4 },
            newKeywords: 2,
          },
        },
      })
      await frame.getByText('Neue Keywords beim Kauf: 2').waitFor()
      await frame.getByText('Grenze je Kauf überschritten.').waitFor()
      await frame.getByRole('button', { name: /^Freigabe über höchstens/ }).waitFor()
      assert.deepEqual(seen.calls, [])
      await close()
    },
  )
  await suite.test('an unavailable check explains why without showing a price', async () => {
    for (const reason of ['running', 'not_shared']) {
      const data = {
        ...preview,
        kind: 'ai_visibility.check',
        state: 'check_unavailable',
        existingCheck: { reason },
        previewId: null,
        items: [],
        maximumCents: 0,
        expectedCents: 0,
        expiresAt: null,
      }
      const { frame, seen, close } = await show(browser, 'purchase', {
        tool: 'ai_preview',
        input: { action: 'topic', topic: 'Rosen', rows: 10 },
        answered: { ...frameData, data },
      })
      await frame.getByText(reason === 'running' ? /läuft schon/ : /nicht freigegeben/).waitFor()
      assert.equal(await frame.getByText(/höchstens/).count(), 0)
      assert.equal(await frame.getByRole('button', { name: /kaufen/i }).count(), 0)
      assert.deepEqual(seen.calls, [])
      await close()
    }
  })
  await suite.test('a declined, refused or expired price buys nothing', async () => {
    const declined = await show(browser, 'purchase', purchases.bereit)
    await declined.frame.getByRole('button', { name: 'Nicht kaufen' }).click()
    await declined.frame.getByText('Du hast den Kauf abgelehnt.').waitFor()
    assert.equal(await declined.frame.getByText(/abgebucht/).count(), 0)
    assert.deepEqual(declined.seen.calls, [])
    await declined.close()

    const refused = await show(browser, 'purchase', purchases.bereit, {
      answer: () => refusal('spending_limit'),
    })
    await refused.frame
      .getByRole('button', { name: /kaufen$/ })
      .first()
      .click()
    await refused.frame.getByText('Eine Grenze ist erreicht. Kennung a1b2c3d4').waitFor()
    await refused.close()

    const old = await show(browser, 'purchase', purchases.abgelaufen, {
      answer: () => toolResult(purchases.bereit.answered),
    })
    assert.equal(await old.frame.getByRole('button', { name: /^Für höchstens/ }).count(), 0)
    await old.frame.getByRole('button', { name: 'Preis neu berechnen' }).click()
    const refreshed = old.frame.getByRole('button', { name: 'Für höchstens 0,05 € kaufen' })
    await refreshed.waitFor()
    await refreshed.dispatchEvent('click', { detail: 2 })
    assert.deepEqual(
      old.seen.calls.map(({ tool, input }) => [tool, input.filter]),
      [['keyword_data_preview', purchases.abgelaufen.input.filter]],
    )
    await old.close()
  })
  await suite.test('a schedule tells what it measures, when and the most it costs', async () => {
    const { frame, seen, close } = await show(browser, 'purchase', purchases.zeitplan, {
      answer: () => toolResult(purchases.zeitplanBeleg.answered),
    })
    await frame.getByRole('heading', { name: 'Zeitplan für höchstens 1,43 €' }).waitFor()
    for (const text of [
      'Rankings jede Woche',
      'Positionen von 42 Keywords',
      /^Jede Woche am Montag um 06:00 Uhr/,
      'Mo., 28. Dez. · Mo., 4. Jan. · Mo., 11. Jan. · Mo., 18. Jan.',
      'Je Lauf höchstens',
      'Je Monat höchstens',
      'Bis 25.03.2027 höchstens',
      'Die Grenze je Monat reicht für 3 von bis zu 5 Läufen im Monat. Weitere fallen bis zum nächsten Monat aus.',
      /^Für alle Läufe fehlen 0,43\s€/,
      /jeder Lauf zählt wie ein Kauf bis 2,00\s€$/,
      /^Automatisch gewählt: Name, Umfang, Rhythmus, Ende, /,
    ])
      await frame.getByText(text).first().waitFor()
    await frame.getByRole('button', { name: 'Zeitplan für höchstens 1,43 € einrichten' }).click()
    await frame.getByRole('heading', { name: 'Der Zeitplan läuft' }).waitFor()
    assert.equal(await frame.getByText(/abgebucht|wieder frei/).count(), 0)
    assert.deepEqual(
      seen.calls.map(({ tool, input }) => [tool, input.previewId]),
      [['purchases_confirm', plan.previewId]],
    )
    await close()
  })
  await suite.test('a schedule without a price to agree to has no button and says why', async () => {
    for (const [sample, title, text] of [
      ['zeitplanSpeichern', 'Der Zeitplan wird nicht teurer', /kostet nicht mehr als vereinbart/],
      ['zeitplanOhneDaten', 'So geht der Zeitplan nicht', /bisher Kennzahlen gekauft/],
      ['zeitplanGrenze', 'So geht der Zeitplan nicht', /die Grenze je Lauf liegt darunter/],
      ['zeitplanGuthaben', 'Zeitplan für höchstens 1,43 €', /0,07\s€/],
    ] as const) {
      const { frame, close } = await show(browser, 'purchase', purchases[sample])
      await frame.getByRole('heading', { name: title }).waitFor()
      await frame.getByText(text).first().waitFor()
      assert.equal(await frame.getByRole('button', { name: /einrichten|kaufen|übernehmen/ }).count(), 0)
      await close()
    }
  })
  await suite.test('without the right or without calls no button appears', async () => {
    for (const more of [
      { result: toolResult(purchases.bereit.answered, allowed('purchase', 'keyword_data_preview', [])) },
      { capabilities: {} },
    ]) {
      const { frame, close } = await show(browser, 'purchase', purchases.bereit, more)
      assert.equal(await frame.getByRole('button').count(), 0)
      await frame.getByText('Suchvolumen und Kennzahlen').waitFor()
      await close()
    }
  })
  // Position and size in the frame, rounded to whole pixels.
  const boxOf = async (part: Locator) => {
    const box = (await part.boundingBox()) ?? assert.fail()
    return Object.values(box).map(Math.round)
  }
  const again: Record<
    string,
    {
      sample: string
      chosen?: object
      price: keyof typeof purchases
      more?: string[]
      asked: object
      after: object
    }
  > = {
    rankings: {
      ...{ sample: 'stand', chosen: { filter: { tracked: true } }, price: 'messung' },
      asked: { filter: { tracked: true } },
      after: { view: 'summary', filter: { tracked: true } },
    },
    local: {
      ...{ sample: 'messung', price: 'rasterFreigabe' },
      asked: { action: 'grid', gridId, keywords: ['laufschuhe kaufen'], devices: ['mobile'] },
      more: ['local_get', 'local_get', 'local_get'],
      after: { view: 'measurements', location: 'Hamburg-Altona', search: 'laufschuhe kaufen' },
    },
    ai: {
      ...{ sample: 'ueberblick', price: 'einzelfrage' },
      asked: { action: 'questions', providers: ['openai', 'gemini', 'perplexity'] },
      after: { view: 'summary', period: '3m' },
    },
  }
  for (const [name, { sample: title, chosen, price, more = [], asked, after }] of Object.entries(again))
    await suite.test(`${name} measures again after its price, and nothing moves`, async () => {
      const url = new URL(`../displays/${name}.ts`, import.meta.url)
      const { cases, answers } = (await import(url.href)) as {
        cases: Record<string, Sample>
        answers: (input: Record<string, unknown>) => object
      }
      const found = cases[title] ?? assert.fail(title)
      const sample = { ...found, input: { ...found.input, ...chosen } }
      const offer = purchases[price]
      for (const width of [360, 800]) {
        const { frame, seen, close, page } = await show(browser, name, sample, {
          width,
          answer: (tool, input) =>
            toolResult(
              tool === offer.tool
                ? offer.answered
                : tool === 'purchases_confirm'
                  ? { ...frameData, data: { ...bought, state: 'delivered', chargedCents: 1 } }
                  : answers(input),
            ),
        })
        const start = frame.getByRole('button', { name: 'Neu messen' })
        const card = frame.locator('main > article')
        const [place, size] = [await boxOf(start), await boxOf(card)]
        const still = async () => {
          await settled(page)
          assert.deepEqual([await boxOf(start), await boxOf(card)], [place, size], `${name} ${width}`)
        }
        await start.click()
        const buy = frame.getByRole('button', { name: /^(Für|Freigabe über) höchstens .* €/ })
        await buy.waitFor()
        await still()
        assert.deepEqual(
          seen.calls.map(({ tool }) => tool),
          [...more, offer.tool],
        )
        assert.partialDeepStrictEqual(seen.calls.at(-1)?.input, asked)
        // The figures below the price are out of reach.
        assert.equal(await frame.locator('.behind[inert]').count(), 1)
        await accessibility(page.frames()[1] ?? assert.fail())

        await frame.getByRole('button', { name: 'Schließen' }).click()
        await still()
        assert.equal(await start.evaluate((button) => button === document.activeElement), true)
        await start.click()
        await buy.click()
        await frame.getByRole('heading', { name: /0,01\s€ abgebucht/ }).waitFor()
        await still()
        assert.equal(seen.calls.filter(({ tool }) => tool === 'purchases_confirm').length, 1)
        await frame.getByRole('button', { name: 'Neue Werte zeigen' }).click()
        await expectCalls(seen, 2 * (more.length + 1) + 2)
        assert.partialDeepStrictEqual(seen.calls.at(-1)?.input, after)
        assert.deepEqual(seen.problems, [])
        await close()
      }

      const meta = allowed(name, sample.tool, [sample.tool])
      const without = await show(browser, name, sample, {
        result: toolResult(sample.answered, meta),
      })
      assert.equal(await without.frame.getByRole('button', { name: 'Neu messen' }).count(), 0)
      await without.close()
    })
  await suite.test('a refused price stands where the figures were and buys nothing', async () => {
    const { cases } = await import('../displays/rankings.ts')
    const { frame, seen, close } = await show(browser, 'rankings', cases.stand ?? assert.fail(), {
      answer: () => refusal('forbidden'),
    })
    await frame.getByRole('button', { name: 'Neu messen' }).click()
    await frame.getByRole('alert').waitFor()
    assert.deepEqual(
      seen.calls.map(({ tool }) => tool),
      ['rankings_preview'],
    )
    await frame.getByRole('button', { name: 'Schließen' }).click()
    assert.equal(await frame.getByRole('alert').count(), 0)
    await close()
  })
  await suite.test('the price is asked for exactly the chosen keywords', async () => {
    const { frame, seen, close } = await show(browser, 'keywords', keywords.zeilen, {
      answer: (tool, input) => toolResult(answers[tool]?.(input) ?? {}),
    })
    // One of them has figures already, the other one costs something.
    const chosen = rows.filter(({ phrase }, index) => index === 2 || phrase.startsWith('laufschuhe für'))
    for (const { phrase } of chosen) await frame.getByRole('checkbox', { name: phrase }).check()
    await frame.getByRole('button', { name: 'Kennzahlen holen' }).click()
    await frame.getByText('1 × unter 0,01 €, dazu 0,01 € je Auftrag').waitFor()
    await frame.getByText('1 Wert vom 19.12.2026').waitFor()
    await frame.getByRole('button', { name: 'Für höchstens 0,02 € kaufen' }).waitFor()
    assert.deepEqual(
      seen.calls.map(({ tool, input }) => [tool, input.keywordIds]),
      [['keyword_data_preview', chosen.map(({ id }) => id)]],
    )
    // Another selection never keeps the old price.
    await frame.getByRole('checkbox', { name: chosen[0]?.phrase ?? '' }).uncheck()
    await frame.getByText('1 Keyword ausgewählt').waitFor()
    assert.equal(await frame.getByRole('button', { name: /kaufen$/ }).count(), 0)
    await close()
  })
  await suite.test('chosen keywords get a status and go into the trash after a question', async () => {
    const { frame, seen, close } = await show(browser, 'keywords', keywords.zeilen, {
      answer: (tool, input) => toolResult(answers[tool]?.(input) ?? {}),
    })
    const [first, second] = rows
    await frame.getByRole('checkbox', { name: `${first?.phrase} auswählen` }).check()
    await frame.getByRole('checkbox', { name: `${second?.phrase} auswählen` }).check()
    await frame.getByRole('button', { name: 'Status setzen' }).click()
    await frame.getByRole('button', { name: 'Bereit zum Schreiben' }).click()
    await frame.getByText('2 Keywords stehen jetzt auf „Bereit zum Schreiben“.').waitFor()
    await frame.getByRole('checkbox', { name: `${first?.phrase} auswählen` }).check()
    await frame.getByRole('button', { name: 'Löschen' }).click()
    assert.equal(
      seen.calls.some(({ tool }) => tool === 'items_delete'),
      false,
    )
    await frame.getByRole('button', { name: 'Ja, löschen' }).click()
    await frame.getByText('1 Keyword liegt im Papierkorb').waitFor()
    assert.equal(await frame.getByText(first?.phrase ?? '', { exact: true }).count(), 0)
    assert.deepEqual(
      seen.calls.map(({ tool, input }) => [tool, input.keywordIds ?? input.ids ?? input.view]),
      [
        ['keyword_groups_list', 'stages'],
        ['keywords_save', [first?.id, second?.id]],
        ['items_delete', [first?.id]],
      ],
    )
    await close()
  })

  await suite.test('columns the tool left out are asked for, chosen ones stay', async () => {
    const { chancen } = keywords
    const { data } = chancen.answered
    const answered = { ...chancen.answered, data: { ...data, items: chances.map((row) => short(row)) } }
    const first = await show(
      browser,
      'keywords',
      { ...chancen, answered },
      {
        answer: () => toolResult(chancen.answered),
      },
    )
    await first.frame.getByText(chances[0]?.phrase ?? '', { exact: true }).waitFor()
    await expectCalls(first.seen, 1)
    const [asked] = first.seen.calls
    assert.deepEqual(
      [asked?.tool, asked?.input.view, asked?.input.limit],
      ['keywords_list', 'chances', chances.length],
    )
    assert.ok((asked?.input.fields as string[]).includes('previousPosition'))
    await first.close()
    // Whoever chose the columns gets no others.
    const chosen = await show(
      browser,
      'keywords',
      { ...chancen, input: { ...chancen.input, fields: ['phrase', 'score'] }, answered },
      { answer: () => toolResult(chancen.answered) },
    )
    await settled(chosen.page)
    assert.deepEqual(chosen.seen.calls, [])
    await chosen.close()
  })
  await suite.test('a check that costs something starts nothing and says so', async () => {
    const { frame, seen, close } = await show(browser, 'page', pages.seite ?? assert.fail(), {
      answer: () => refusal('conflict', { reason: 'needs_purchase' }),
    })
    await frame.getByRole('button', { name: 'Seite nachprüfen' }).first().click()
    await frame.getByText('Diese Prüfung kostet hier etwas, gestartet ist nichts.').waitFor()
    assert.deepEqual(
      seen.calls.map(({ tool }) => tool),
      ['audit_start'],
    )
    await close()
  })
  await suite.test('a report wears the colors of the agency and nothing else', async () => {
    const styled = async (look: object) => {
      const { page, seen, close } = await show(browser, 'report', branded(look))
      await settled(page)
      const inside = page.frames()[1] ?? assert.fail()
      const found = await inside.evaluate(() => {
        const sheet = document.querySelector('.sheet') ?? document.body
        const cover = sheet.querySelector('.cover') ?? document.body
        return {
          style: sheet.getAttribute('style') ?? '',
          name: sheet.className,
          font: getComputedStyle(sheet).fontFamily,
          line: getComputedStyle(cover).borderBottomColor,
        }
      })
      assert.deepEqual([seen.problems, seen.requests], [[], []])
      await close()
      return found
    }
    const good = await styled({ primary: '#1d3a8a', accent: '#f59e0b', font: 'classic' })
    assert.match(good.name, /\bbranded\b.*\bfont-classic\b/)
    assert.match(good.font, /^Georgia/)
    assert.equal(good.line, 'rgb(245, 158, 11)')
    // Too light for white text, no color at all, or a font nobody offers.
    for (const bad of [
      { primary: '#ffee99' },
      { primary: 'red;background:url(https://evil.example)' },
      { primary: 'var(--fg)' },
    ]) {
      const { style, name } = await styled({ ...bad, font: 'x;color:red' })
      assert.equal(style, '', JSON.stringify(bad))
      assert.doesNotMatch(name, /branded|font-/)
    }
    const half = await styled({ primary: '#1d3a8a', accent: '#fff}body{x', font: 'constructor' })
    assert.doesNotMatch(half.style + half.name, /body|constructor/)
    assert.equal(half.line, 'rgb(29, 58, 138)')
  })

  type Use = {
    display: string
    sample: string
    act: (frame: FrameLocator) => Promise<void>
    // The calls in their order with the fields that matter.
    calls: [tool: string, input: object][]
  }
  const press = (frame: FrameLocator, name: string | RegExp) =>
    frame.getByRole('button', { name }).first().click()
  const uses: Record<string, Use> = {
    'another period and one keyword with a way back': {
      ...{ display: 'rankings', sample: 'verlauf' },
      act: async (frame) => {
        await press(frame, '12 Monate')
        await press(frame, 'Gewinner und Verlierer')
        await press(frame, 'Zurück')
        await frame.getByRole('heading', { name: 'Verlauf der Rankings' }).waitFor()
      },
      calls: [
        ['rankings_get', { view: 'timeline', period: '12m' }],
        ['rankings_get', { view: 'movers' }],
      ],
    },
    'a task from the answers of AI services': {
      ...{ display: 'ai', sample: 'matrix' },
      act: async (frame) => {
        await press(frame, 'Aufgabe anlegen')
        // The task is shown before it is made.
        await frame.getByRole('button', { name: 'Aufgabe anlegen' }).last().click()
        await frame.getByText('Aufgabe 41 ist angelegt.').waitFor()
      },
      calls: [['actions_save', { action: 'create' }]],
    },
    'only the opened part of a page is loaded': {
      ...{ display: 'page', sample: 'seite' },
      act: async (frame) => {
        await press(frame, 'Klickweg von der Startseite')
        await press(frame, 'Seite nachprüfen')
        await press(frame, 'Stand abrufen')
        // The last call is on its way until its answer is on screen.
        await frame.getByText('Die Prüfung ist fertig.').waitFor()
      },
      calls: [
        ['page_details', { sections: ['route'] }],
        ['audit_start', { action: 'recheck' }],
        ['audit_overview', { view: 'progress' }],
      ],
    },
    'a finding becomes a task and is checked again': {
      ...{ display: 'audit', sample: 'befund' },
      act: async (frame) => {
        await press(frame, 'Aufgabe anlegen')
        await frame.getByText('Aufgabe 58 ist angelegt.').waitFor()
        await press(frame, 'Betroffene Seiten nachprüfen')
        await frame.getByRole('button', { name: 'Stand abrufen' }).waitFor()
      },
      calls: [
        ['actions_save', { action: 'create' }],
        ['audit_start', { action: 'recheck' }],
      ],
    },
    'a result goes back with an instruction, approving only opens the app': {
      ...{ display: 'task', sample: 'freigabe' },
      act: async (frame) => {
        await press(frame, 'In Crawl Foundry freigeben')
        await press(frame, 'Zurück mit Anweisung')
        await press(frame, 'Anweisung senden')
        await frame.getByLabel('Was soll anders werden?').fill(' Bitte kürzer. ')
        await press(frame, 'Anweisung senden')
        await frame.getByText('Das Ergebnis gilt als überholt.').waitFor()
        assert.equal(await frame.getByRole('button', { name: /freigeben|Zurück/ }).count(), 0)
      },
      calls: [['actions_save', { action: 'instruct', taskId: '41', text: 'Bitte kürzer.' }]],
    },
    'a report is saved as a draft with the chapters and the look on screen': {
      ...{ display: 'report', sample: 'vorschau' },
      act: async (frame) => {
        await press(frame, 'Brief')
        await press(frame, /^Kapitel/)
        await frame.getByRole('checkbox', { name: 'Google-Suche' }).uncheck()
        assert.equal(await frame.getByRole('heading', { name: 'Google-Suche' }).count(), 0)
        await press(frame, 'Als Entwurf speichern')
        await frame.getByText('Verschickt ist nichts.').waitFor()
      },
      calls: [
        [
          'reports_save',
          {
            ...{ action: 'create', draft: true, layout: 'letter' },
            ...{ from: '2026-11-01', to: '2026-11-30' },
            chapters: ['summary', 'rankShare', 'movers', 'ai'],
          },
        ],
      ],
    },
    'a result page is compared with the own page and becomes a task': {
      ...{ display: 'serp', sample: 'treffer' },
      act: async (frame) => {
        await press(frame, 'Mit eigener Seite vergleichen')
        await frame.getByText('4 von 10 Seiten gelesen.').waitFor()
        await press(frame, 'Stand abrufen')
        await press(frame, 'Gliederungen zeigen')
        await press(frame, /^laufmagazin\.example/)
        await frame.getByText('Dämpfung und Sprengung').waitFor()
        await press(frame, 'Neu vergleichen')
        await press(frame, 'Stand abrufen')
        await frame.getByText('pronation').waitFor()
        await press(frame, 'Zurück')
        await frame.getByRole('heading', { name: 'Häufige Fragen' }).waitFor()
      },
      calls: [
        ['serp_benchmark', { lookupId }],
        ['serp_get', { view: 'benchmark', benchmarkId }],
        ['serp_get', { view: 'benchmark', benchmarkId, outline: true }],
        ['serp_benchmark', { lookupId, fresh: true }],
        ['serp_get', { view: 'benchmark', benchmarkId }],
      ],
    },
    'the lost keywords of the worst month': {
      ...{ display: 'domain', sample: 'verlauf' },
      act: async (frame) => {
        await press(frame, 'Was da verloren ging')
        await frame.getByRole('heading', { name: 'Was sich geändert hat' }).waitFor()
        await press(frame, 'Zurück')
        await frame.getByRole('heading', { name: 'Verlauf', exact: true }).waitFor()
      },
      calls: [
        ['domains_history', { view: 'changes', state: 'lost', from: '2026-08-31', to: '2026-09-30' }],
      ],
    },
  }
  for (const [title, { display, sample, act, calls }] of Object.entries(uses))
    await suite.test(title, async () => {
      const url = new URL(`../displays/${display}.ts`, import.meta.url)
      const samples = (await import(url.href)) as {
        cases: Record<string, Sample>
        answers: (input: Record<string, unknown>) => object
      }
      const shown = await show(browser, display, samples.cases[sample] ?? assert.fail(sample), {
        answer: (_, input) => toolResult(samples.answers(input)),
      })
      await act(shown.frame)
      const { seen } = shown
      assert.equal(seen.calls.length, calls.length)
      assert.partialDeepStrictEqual(
        seen.calls.map(({ tool, input }) => [tool, input]),
        calls,
      )
      assert.deepEqual(seen.problems, [])
      await shown.close()
    })
})
