// The own AI of a person: connected, checked and left where a question stands, in the account and
// beside a text. The balance only pays after an own click and its price.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import type { PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { aiServer, command, reopen } from './ai-server.ts'
import { pictures } from './browser.ts'
import { chatServer } from './chat-server.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/ai-connect/'

await test('the own AI in the chat and in the account', async (t) => {
  await using p = await product()
  const { page, site, clean, dialog } = p
  await mkdir(shots, { recursive: true })
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home =
    (await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')) ?? ''
  const chat = await chatServer(p)
  const ai = await aiServer(p)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.origin })
  const dock = page.getByRole('region', { name: 'Fragen', exact: true })
  const head = dock.locator('.ai-head')
  const card = page.getByRole('region', { name: 'Deine KI', exact: true }).and(page.locator('.ai-card'))
  const question = dock.getByRole('textbox', { name: 'Deine Frage' })
  const again = async () => {
    await page.reload()
    await head.and(page.locator(':enabled')).waitFor()
  }
  // Both themes and sizes with pictures. Without them the narrow one is the strict one.
  const looks = async (name: string) => {
    for (const mode of pictures ? (['light', 'dark'] as const) : (['light'] as const)) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), mode)
      for (const width of pictures ? [1440, 375] : [375]) {
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 })
        // The bar has an action of its own beside the one of the page behind it.
        const behind = page.locator('.frame').first()
        const beside = (await dock.count()) > 0 && width > 375
        if (beside) await behind.evaluate((node: HTMLElement) => (node.inert = true))
        await verifyLayout(page, `${name} ${mode} ${width}`)
        if (beside) await behind.evaluate((node: HTMLElement) => (node.inert = false))
        if (pictures && name.startsWith('konto'))
          await page.locator('.ai-account').evaluate((node) => node.scrollIntoView({ block: 'center' }))
        const look = mode === 'dark' ? 'dunkel' : 'hell'
        if (pictures) await page.screenshot({ path: `${shots}${name}-${width}-${look}.png` })
      }
      await accessibility(page)
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await page.setViewportSize({ width: 1440, height: 900 })
  }

  await t.test('the first time a window with a picture leads to the command', async () => {
    await page.evaluate(
      ([key]) => sessionStorage.setItem(key!, '{"kind":"chat"}'),
      ['cf.dock.' + site.fixture.owner.subject],
    )
    await page.goto(site.origin + home)
    await head.getByText('Keine KI verbunden').waitFor()
    await head.click()
    await dialog.getByRole('heading', { name: 'Welche KI soll antworten?' }).waitFor()
    await looks('fenster-auswahl')
    await dialog.getByRole('button', { name: /^Gemini/ }).click()
    await dialog.locator('.ai-preview').getByText('Über deinen Gemini-Schlüssel').waitFor()
    await dialog.getByRole('button', { name: /^Claude/ }).click()
    await dialog.getByRole('button', { name: 'Weiter' }).click()
    await dialog.getByText(command).first().waitFor()
    await looks('fenster-claude')
    await page.setViewportSize({ width: 375, height: 812 })
    const field = dialog.locator('.ai-command')
    assert.equal(await field.locator('code').textContent(), command)
    assert.ok(await field.evaluate((node) => node.scrollWidth <= node.clientWidth))
    await dialog.getByRole('button', { name: 'Befehl kopieren' }).click()
    await dialog.getByRole('button', { name: 'Kopiert' }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command)
    await page.setViewportSize({ width: 1440, height: 900 })
    // One command for one look.
    assert.equal(ai.posts.filter(([path]) => path === 'starter/code').length, 1)
    // The computer is there, its plan is looked at a moment later.
    ai.connect('claude_computer', 'signed_out')
    await dialog.getByText('Computer verbunden, Abo wird geprüft …').waitFor()
    ai.connect('claude_computer')
    await dialog.getByRole('heading', { name: 'Claude ist verbunden' }).waitFor()
    await looks('fenster-verbunden')
    await dialog.getByRole('button', { name: 'Fertig' }).click()
    await head.getByText('Über dein Claude-Abo').waitFor()
    await head.getByText('Bereit').waitFor()
  })

  await t.test('a plan answers without a price, and the answer names it', async () => {
    chat.way = 'claude_computer'
    await question.fill('Welche Seite zuerst?')
    await question.press('Enter')
    await dock.getByText('Rosen stehen gut da.').waitFor()
    assert.equal(chat.asked.at(-1)?.way, 'claude_computer')
    await dock.locator('.chat-note').getByText('Über dein Claude-Abo').waitFor()
  })

  const place = () =>
    card.evaluate((node) => {
      const { y, height } = node.getBoundingClientRect()
      return [Math.round(y), Math.round(height)].join(' ')
    })
  await t.test('every state has its sentence and its step in the same place', async () => {
    const states: [PersonalWay, string | null, string, string][] = [
      ['claude_computer', null, 'Claude ist verbunden', 'bereit'],
      ['claude_computer', 'offline', 'Dein Computer ist aus', 'aus'],
      ['claude_computer', 'working', 'Claude arbeitet gerade', 'arbeitet'],
      ['claude_computer', 'limit', 'Dein Claude-Kontingent ist aufgebraucht', 'kontingent'],
      ['claude_computer', 'signed_out', 'Bitte neu bei Claude anmelden', 'anmelden'],
      ['claude_computer', 'outdated', 'Claude Code braucht ein Update', 'update'],
      ['claude_computer', 'blocked', 'Claude Code startet nicht sicher', 'unsicher'],
      ['claude_computer', 'error', 'Claude antwortet nicht', 'fehler'],
      ['chatgpt_plan', 'reconnect', 'Bitte neu bei ChatGPT anmelden', 'chatgpt-neu'],
      ['chatgpt_plan', 'ineligible', 'Dein ChatGPT-Abo reicht nicht', 'chatgpt-abo'],
      ['gemini_key', 'reconnect', 'Google lehnt den Schlüssel ab', 'gemini-neu'],
      ['gemini_key', 'daily_limit', 'Die Tagesgrenze ist erreicht', 'grenze'],
    ]
    let still: string | undefined
    for (const [way, reason, title, name] of states) {
      ai.links.clear()
      ai.connect(way, reason)
      await again()
      await head.click()
      await card.getByRole('heading', { name: title }).waitFor()
      if (reason === 'offline') {
        await card.getByText(reopen, { exact: true }).waitFor()
        await card.getByRole('button', { name: 'Befehl kopieren' }).click()
        await card.getByRole('button', { name: 'Kopiert' }).waitFor()
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), reopen)
      }
      still ??= await place()
      assert.equal(await place(), still, name)
      // Nothing is cut off.
      const cut = await card
        .locator('.ai-body, .ai-middle')
        .evaluateAll((all: Element[]) =>
          all
            .filter((node) => node.scrollHeight > node.clientHeight + 1)
            .map((node) => [node.className, node.scrollHeight, node.clientHeight].join(' ')),
        )
      assert.deepEqual(cut, [], name)
      await looks('karte-' + name)
    }
  })

  await t.test('a refused starter address offers no command', async () => {
    ai.links.clear()
    ai.connect('claude_computer', 'offline')
    ai.reopenCommand = null
    await again()
    await head.click()
    await card.getByRole('heading', { name: 'Claude ist noch nicht eingerichtet' }).waitFor()
    assert.equal(await card.locator('.ai-command').count(), 0)
    ai.reopenCommand = reopen
  })

  await t.test('without the own AI the question waits, and the balance is an own click', async () => {
    ai.links.clear()
    ai.connect('claude_computer', 'offline')
    await again()
    const { length } = chat.asked
    await question.fill('Was ist neu?')
    await question.press('Enter')
    await card.getByRole('heading', { name: 'Dein Computer ist aus' }).waitFor()
    assert.equal(await question.inputValue(), 'Was ist neu?')
    assert.equal(chat.asked.length, length)
    assert.equal(await dock.getByRole('button', { name: 'Mit Guthaben fragen' }).count(), 0)
    // Only where the server offers it.
    ai.wallet = true
    chat.payer = 'wallet'
    await again()
    await question.fill('Was ist neu?')
    await looks('guthaben')
    await dock.getByRole('button', { name: /^Mit Guthaben fragen/ }).click()
    const pay = dock.getByRole('button', { name: 'Für höchstens 1,00 € fragen' })
    await pay.waitFor()
    assert.equal(chat.asked.length, length)
    assert.deepEqual(chat.quoted.at(-1), { payWith: 'wallet' })
    await pay.click()
    await dock.getByText('Rosen stehen gut da.').last().waitFor()
    assert.equal(chat.asked.length, length + 1)
    assert.ok('payWith' in chat.asked.at(-1)! && chat.asked.at(-1)!.payWith === 'wallet')
    chat.payer = null
    ai.wallet = false
  })

  await t.test('disconnecting asks once and says what stays', async () => {
    ai.preferred = 'claude_computer'
    await again()
    await head.click()
    await card.getByRole('button', { name: 'Trennen' }).click()
    await card.getByRole('heading', { name: 'Claude trennen?' }).waitFor()
    await looks('karte-trennen')
    await card.getByRole('button', { name: 'Behalten' }).click()
    await card.getByRole('heading', { name: 'Dein Computer ist aus' }).waitFor()
    await card.getByRole('button', { name: 'Trennen' }).click()
    await card.getByRole('button', { name: 'Claude trennen' }).click()
    await head.getByText('Keine KI verbunden').waitFor()
    assert.equal(ai.preferred, null)
    assert.ok(
      ai.posts.some(
        ([path, body]) => path === 'starter' && (body as { action: string }).action === 'remove',
      ),
    )
  })

  await t.test('Gemini takes a key, keeps none in the field and names the bill', async () => {
    // Google bills in dollars. The rate of the operator turns them into euros.
    await page.route('**/api/v1/dashboard', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { sites: object[] }
      const sites = body.sites.map((view) => ({ ...view, eurPerUsd: '0.9' }))
      await route.fulfill({ response, json: { ...body, sites } })
    })
    await again()
    await head.click()
    await dialog.getByRole('button', { name: /^Gemini/ }).click()
    await dialog.getByRole('button', { name: 'Weiter' }).click()
    await dialog.getByText('Google rechnet direkt mit dir ab.').waitFor()
    await looks('fenster-gemini')
    assert.doesNotMatch(await dialog.innerText(), /kostenlos|gratis/i)
    const key = dialog.getByLabel('Gemini-Schlüssel')
    await key.fill('kurz')
    await dialog.getByRole('button', { name: 'Prüfen', exact: true }).click()
    await dialog.getByText('Das sieht nicht wie ein Schlüssel aus.').waitFor()
    ai.refuseKey = true
    await key.fill('made_up_key_for_this_test')
    await dialog.getByRole('button', { name: 'Prüfen', exact: true }).click()
    await dialog.getByText('Google nimmt diesen Schlüssel nicht an.').waitFor()
    assert.equal(await key.inputValue(), '')
    ai.refuseKey = false
    await key.fill('made_up_key_for_this_test')
    await key.press('Enter')
    await dialog.getByRole('heading', { name: 'Gemini ist verbunden' }).waitFor()
    await dialog.getByRole('button', { name: 'Fertig' }).click()
    // What Google may charge stands there before the question is sent.
    chat.way = 'gemini_key'
    const { length } = chat.asked
    await question.fill('Und jetzt?')
    await question.press('Enter')
    const price = dock.getByRole('region', { name: 'Preis dieser Frage' })
    await price.getByText('Von Google an dich').waitFor()
    assert.equal(chat.asked.length, length)
    await looks('gemini-preis')
    // The way back keeps the question.
    await dock.getByRole('button', { name: 'Zurück' }).click()
    assert.equal(await question.inputValue(), 'Und jetzt?')
    await question.press('Enter')
    await price.getByText('Von Google an dich').waitFor()
    await dock.getByRole('button', { name: /^Für höchstens 0,12\s€ fragen$/ }).click()
    await dock.locator('.chat-note').getByText('Über deinen Gemini-Schlüssel').waitFor()
    assert.equal(chat.asked.at(-1)?.way, 'gemini_key')
    assert.equal(await question.inputValue(), '')
    chat.way = undefined
  })

  await t.test('ChatGPT signs in beside the page and the draft stays', async () => {
    // Only the operator of an installation of its own gets it.
    await again()
    await head.click()
    await card.getByRole('button', { name: 'Gemini' }).waitFor()
    assert.equal(await card.getByRole('button', { name: 'ChatGPT' }).count(), 0)
    const pg = new Client({ connectionString: site.urls.migrate })
    await pg.connect()
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    await pg.end()
    await again()
    await question.fill('Ein Entwurf')
    await head.click()
    await card.getByRole('button', { name: 'ChatGPT' }).click()
    await looks('karte-chatgpt')
    ai.chatgpt = 'denied'
    await card.getByRole('button', { name: 'Mit ChatGPT verbinden' }).click()
    await card.getByText('Du hast bei ChatGPT abgelehnt.').waitFor()
    ai.chatgpt = 'connected'
    await card.getByRole('button', { name: 'Mit ChatGPT verbinden' }).click()
    await card.getByRole('heading', { name: 'ChatGPT ist verbunden' }).waitFor()
    assert.equal(await question.inputValue(), 'Ein Entwurf')
    assert.equal(page.context().pages().length, 1)
    // The newest one answers. The other is one click away.
    await card.getByRole('button', { name: 'Gemini' }).click()
    await card.getByText('Chat und Texte laufen gerade über eine andere KI.').waitFor()
    await card.getByRole('button', { name: 'Verwenden' }).click()
    await head.getByText('Über deinen Gemini-Schlüssel').waitFor()
    assert.equal(ai.preferred, 'gemini_key')
    // Away from the own computer it says why it cannot work.
    ai.links.clear()
    ai.connect('claude_computer')
    ai.preferred = null
    ai.closed.chatgpt_plan = 'public_address'
    await again()
    await head.click()
    await card.getByRole('button', { name: 'ChatGPT' }).click()
    await card.getByRole('heading', { name: 'ChatGPT geht nur am eigenen Rechner' }).waitFor()
    await looks('karte-chatgpt-adresse')
    ai.closed.chatgpt_plan = 'cloud'
    await again()
    await head.click()
    await card.getByRole('button', { name: 'Gemini' }).waitFor()
    assert.equal(await card.getByRole('button', { name: 'ChatGPT' }).count(), 0)
    ai.closed = {}
  })

  await t.test('the account shows the same card, and a phone says where to connect', async () => {
    await page.evaluate(() => sessionStorage.clear())
    await page.goto(site.origin + '/account')
    await card.getByRole('heading', { name: 'Claude ist verbunden' }).waitFor()
    await looks('konto')
    await card.getByRole('button', { name: 'Trennen' }).click()
    await card.getByRole('button', { name: 'Claude trennen' }).click()
    const main = page.getByRole('main')
    const connect = main.getByRole('button', { name: 'KI verbinden' })
    await connect.waitFor()
    await looks('konto-leer')
    assert.notEqual(ai.posts.at(-1)?.[0], 'starter/code')
    await page.setViewportSize({ width: 375, height: 812 })
    await connect.click()
    await dialog.getByRole('button', { name: 'Weiter' }).click()
    await dialog.getByRole('heading', { name: 'Claude verbindest du am Computer' }).waitFor()
    await verifyLayout(page, 'phone')
    if (pictures) await page.screenshot({ path: shots + 'fenster-handy.png' })
    assert.equal(await dialog.getByRole('button', { name: 'Befehl kopieren' }).count(), 0)
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  await t.test('who hides AI sees none of it, and the connection stays', async () => {
    ai.links.clear()
    ai.connect('claude_computer')
    const main = page.getByRole('main')
    const own = page.getByRole('region', { name: 'Deine KI', exact: true })
    await page.goto(site.origin + '/account')
    await card.getByRole('heading', { name: 'Claude ist verbunden' }).waitFor()
    const choice = main.getByRole('checkbox', { name: 'KI-Funktionen anzeigen', exact: true })
    await choice.click()
    await own.first().waitFor({ state: 'detached' })
    await main.getByText('Deine verbundene KI bleibt gespeichert', { exact: false }).waitFor()
    await looks('ki-aus-konto')
    const reads: string[] = []
    const count = (request: { url: () => string }) => {
      if (/\/ai-payer|\/account\/(starter|chatgpt|gemini)/.test(request.url())) reads.push(request.url())
    }
    page.on('request', count)
    const { length } = ai.posts
    await page.reload()
    await choice.waitFor()
    await page.waitForLoadState('networkidle')
    assert.equal(await own.count(), 0)
    // Back from ChatGPT in the same tab, with nowhere to show the result.
    const address = home + '/chat'
    await page.evaluate(
      (value) => sessionStorage.setItem('cf.ai.back', JSON.stringify({ address: value, extra: false })),
      address,
    )
    // With an option it loads anew, as it does after the sign-in.
    await page.goto(site.origin + '/?chatgpt=connected', { waitUntil: 'load' })
    await main.getByText('Du hast KI-Funktionen ausgeblendet').waitFor()
    assert.equal(page.url(), site.origin + address)
    await page.waitForLoadState('networkidle')
    assert.equal(await dialog.count(), 0)
    await looks('ki-aus-chat')
    assert.deepEqual(reads, [])
    page.off('request', count)
    await main.getByRole('button', { name: 'KI-Funktionen wieder anzeigen' }).click()
    await main.locator('.ai-head').getByText('Über dein Claude-Abo').waitFor()
    assert.equal(await dialog.count(), 0)
    assert.equal(ai.posts.length, length)
  })
  clean()
})
