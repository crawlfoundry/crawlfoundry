import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { readiness } from './agent-readiness.ts'
import { build } from 'esbuild'
import { AxeBuilder } from '@axe-core/playwright'
import {
  CompanyBrief,
  CompanyBriefText,
  ConfirmCompanyBrief,
  WriteCompanyBrief,
} from '@crawlfoundry/contracts/company'
import { AgentsView, ConfigureAgent } from '@crawlfoundry/contracts/agents'
import { starterCommand } from '@crawlfoundry/contracts/computer'
import { Order } from '@crawlfoundry/contracts/orders'
import { verifyLayout } from './checks.ts'
import { expectInvalidResponse } from './browser.ts'
import { withComponent } from './component-page.ts'

const [workspaceId, organizationId, analysis] = Array.from({ length: 3 }, () => randomUUID()) as [
  string,
  string,
  string,
]
// The real setup with its hooks and HTTP client. Only the server is played.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider,useQueryClient} from '@tanstack/react-query'
  import {PageContext} from './context.ts'
  import {translator} from './messages.ts'
  import {workspaceApi} from './api.ts'
  import {AgentSetup} from './agents-setup.tsx'
  import {OrderRows} from './order-list.tsx'
  const snapshot={generation:1}
  function Page({locale,latest,orders}) {
    const cache=useQueryClient()
    const site={workspaceId:'${workspaceId}',organizationId:'${organizationId}',organization:'Alpenrad',domain:'alpenrad.example',accessRevision:'one',revision:1,
      modules:['knowledge','agents'],operations:[],latest:latest?{}:null}
    const feed={getSnapshot:()=>snapshot,refresh:()=>void cache.invalidateQueries({queryKey:['feature']}),restart:()=>{window.restarted=true}}
    return <PageContext.Provider value={{data:{identity:{session:window.session},sites:[site]},site,generation:1,locale,path:'/action',search:{},
      t:translator(locale),feed,client:workspaceApi('test',site),openSite:()=>{window.left=true},go:()=>{window.left=true},href:()=>'/action'}}>
      <main id="main">{orders?<OrderRows rows={orders}/>:<AgentSetup/>}</main>
    </PageContext.Provider>
  }
  let key=0
  const root=createRoot(document.getElementById('root'))
  window.addEventListener('show',({detail})=>{
    document.documentElement.dataset.theme=detail.theme
    document.documentElement.lang=detail.locale
    window.left=window.restarted=undefined
    window.session='test'+ ++key
    root.render(<QueryClientProvider client={new QueryClient()} key={key}><Page {...detail}/></QueryClientProvider>)
  })
`
const summary =
  'Alpenrad verkauft und repariert Fahrräder und E-Bikes in Innsbruck. Kunden sind vor allem Pendler und Familien aus der Region. Auf der Website spricht Alpenrad seine Kunden mit Du an.'
const offer = {
  maximumCents: 1,
  stored: true,
  automatic: true,
  balance: null as 'enough' | 'short' | null,
  address: true,
}

await test('the text about the company fills itself and starting the team confirms it once', async () => {
  const css = await build({
    entryPoints: [
      'packages/ui/src/theme.css',
      'apps/web/src/agents.css',
      'apps/web/src/ai-connect.css',
    ].map((p) => resolve(p)),
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    const fresh = {
      models: true,
      text: null as string | null,
      offer: offer as typeof offer | null,
      result: { status: 'ready', text: summary } as { status: string; text?: string },
      paid: null as CompanyBrief['paid'],
      // Held back until the test lets it go.
      wait: undefined as Promise<void> | undefined,
      reading: undefined as Promise<void> | undefined,
      profile: null as { id: string; version: number; updatedAt: number } | null,
      refuse: false,
      refuseTeam: false,
      broken: false,
      // The own AI of the person, and why it cannot write.
      ai: null as null | 'ready' | 'limit',
      wallet: false,
    }
    let state = { ...fresh }
    let written: WriteCompanyBrief[] = []
    let confirmed: ConfirmCompanyBrief[] = []
    let notes: unknown[] = []
    let analyses = 0
    let agents: ConfigureAgent[] = []
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      const body = () => request.postDataJSON() as Record<string, unknown>
      const json = (value: unknown) => route.fulfill({ json: value })
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="de"><title>Agenten einrichten</title><meta name="viewport" content="width=device-width"><body><div id="root"></div>',
        })
      if (path.endsWith('/documents/read-source')) {
        const { name, base64 } = body()
        assert.equal(base64, Buffer.from('Beispiel').toString('base64'))
        await state.reading
        return json({ title: 'Preise', origin: name, content: 'Versand ab 5 Euro.' })
      }
      if (path.endsWith('/account/starter'))
        return json({
          enabled: true,
          reopenCommand: starterCommand(new URL(request.url()).origin),
          device: null,
          orders: [],
          failures: [],
        })
      if (path.endsWith('/ai-payer')) {
        const reason = state.ai === 'ready' ? null : (state.ai ?? 'disconnected')
        const payer = state.ai
          ? { way: 'claude_computer', provider: 'Claude', ready: !reason, reason }
          : { way: 'own_key', provider: 'OpenRouter', ready: true, reason: null }
        return json({
          ...{ preferred: null, models: [], wallet: state.wallet, chat: payer, text: payer },
          ways: ['chatgpt_plan', 'claude_computer', 'gemini_key'].map((way) => ({
            ...{ way, model: null, next: 'none', connected: !!state.ai && way === 'claude_computer' },
            ...(state.ai && way === 'claude_computer'
              ? { state: reason ? 'unavailable' : 'ready', reason }
              : { state: 'disconnected', reason: 'disconnected' }),
          })),
        })
      }
      if (path.endsWith('/company/brief')) {
        const { text, paid } = state
        const { payWith } = body()
        const offer = state.ai === 'limit' && !payWith ? null : state.offer
        const brief = CompanyBrief.parse({ workspaceId, text, paid, offer })
        if (!state.broken) return json(brief)
        // Only the first read fails. Starting the team fetches the brief again.
        state.broken = false
        return json({ ...brief, text: 5, offer: { ...offer, maximumCents: 'viel', stored: null } })
      }
      if (path.endsWith('/company/brief/text')) {
        written.push(WriteCompanyBrief.parse(body()))
        await state.wait
        if (state.result.status !== 'unreachable')
          state.paid = { cents: (state.paid?.cents ?? 0) + 1, exact: true }
        return json(CompanyBriefText.parse({ ...state.result, paid: state.paid })).catch(() => undefined)
      }
      if (path.endsWith('/company/profile')) {
        if (state.refuse)
          return route.fulfill({ status: 503, json: { error: 'unavailable', requestId: randomUUID() } })
        const sent = ConfirmCompanyBrief.parse(body())
        confirmed.push(sent)
        state.profile = { id: sent.documentId, version: 0, updatedAt: 1 }
        return json({ profileVersion: 0 })
      }
      if (path.endsWith('/company/analysis')) {
        analyses++
        return json({ status: 'created', packageId: analysis })
      }
      if (path.endsWith('/company'))
        return json({
          workspaceId,
          canManage: true,
          stamp: null,
          profile: state.profile,
          goal: null,
          proposal: null,
          accepted: null,
          rejectedAt: null,
          analysis: null,
          outdated: [],
        })
      if (path.endsWith('/agents/readiness')) return json(readiness(organizationId))
      if (path.endsWith('/agent-models'))
        return state.models
          ? json({
              organizationId,
              canManage: true,
              revision: 0,
              selection: { policy: 'auto' },
              checkedAt: null,
              options: [
                {
                  model: 'probe/klein',
                  name: 'Probe Klein',
                  maker: 'Probe',
                  tier: 'cheap',
                  state: 'offered',
                  successor: null,
                  storage: { kind: 'none' },
                  typicalRunMilliCents: 400,
                  place: { kind: 'seat', countries: ['DE'], complete: true },
                },
              ],
            })
          : route.fulfill({ status: 404, json: { error: 'not_found', requestId: randomUUID() } })
      if (path.endsWith('/agents') && request.method() === 'POST') {
        if (state.refuseTeam)
          return route.fulfill({ status: 503, json: { error: 'unavailable', requestId: randomUUID() } })
        const agent = ConfigureAgent.parse(body())
        agents.push(agent)
        const { type } = agent
        return json({
          status: 'created',
          agent: {
            ...agent,
            organizationId,
            role: type === 'strategist' || type === 'reviewer' || type === 'watcher' ? type : 'maker',
            state: 'active',
            pausedBy: null,
            revision: 1,
            createdAt: 1,
            removedAt: null,
          },
        })
      }
      if (path.endsWith('/agents'))
        return json(
          AgentsView.parse({
            organizationId,
            channel: 'selfhost',
            canManage: true,
            environment: { organizationId, kind: 'crawlfoundry', revision: 0, changedAt: null },
            models: [
              { provider: 'crawlfoundry', model: 'probe/klein', label: 'Probe Klein', available: true },
            ],
            agents: [],
          }),
        )
      if (path.endsWith('/work-packages')) return json({ workspaceId, revision: 1, packages: [] })
      if (path.endsWith('/start'))
        return json({ agentId: analysis, plannedAt: null, maximumCents: 40, availableCents: 2500 })
      if (path.endsWith('/documents/save')) {
        const { id, title, body: note } = body()
        notes.push(note)
        return json({
          workspaceId,
          id,
          kind: 'note',
          title,
          createdAt: 1,
          updatedAt: 1,
          version: 0,
          body: note,
        })
      }
      if (path.endsWith('/automation/job-links')) return json({ items: [] })
      // Search Console and the computer have no answer here.
      if (/\/(sources|google|computer)/.test(path))
        return route.fulfill({ status: 404, json: { error: 'not_found', requestId: randomUUID() } })
      errors.push(request.method() + ' ' + path)
      await route.abort()
    })
    await page.goto('http://127.0.0.1/')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()

    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    const button = (name: string) => main.getByRole('button', { name, exact: true })
    const says = (text: string | RegExp) => main.getByText(text).first().waitFor()
    const field = main.getByLabel('Zusammenfassung deiner Website')
    const gone = () => page.waitForFunction(() => 'left' in window && window.left === true)
    const show = async (
      next: Partial<typeof fresh> = {},
      {
        locale = 'de',
        theme = 'light',
        latest = true,
        open = true,
        orders = undefined as Order[] | undefined,
      } = {},
    ) => {
      state = { ...fresh, ...next }
      written = []
      confirmed = []
      notes = []
      agents = []
      analyses = 0
      await page.evaluate((detail) => dispatchEvent(new CustomEvent('show', { detail })), {
        locale,
        theme,
        latest,
        orders,
      })
      if (open && !orders)
        await main
          .locator('.ac-steps-bar')
          .getByRole('button', { name: locale === 'de' ? 'Bestätigen' : 'Confirm' })
          .click()
    }
    const theme = (value: string) =>
      page.evaluate((next) => {
        document.documentElement.dataset.theme = next
      }, value)
    const screens = async (name: string) => {
      for (const look of ['light', 'dark']) {
        await theme(look)
        for (const width of [1280, 375]) {
          await page.setViewportSize({ width, height: 900 })
          await verifyLayout(page, name + ' ' + width)
          await page.screenshot({
            path: `.agent-work/staging/browser/company-brief-${name}-${look}-${width}.png`,
            fullPage: true,
          })
        }
        const { violations } = await new AxeBuilder({ page })
          .setLegacyMode()
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze()
        assert.deepEqual(
          violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
          [],
        )
      }
      await theme('light')
      await page.setViewportSize({ width: 1280, height: 900 })
    }

    // Reading starts on the last step only, and the team can already start.
    let release = () => {}
    const wait = new Promise<void>((done) => (release = done))
    await show({ wait }, { open: false })
    await button('Weiter').waitFor()
    assert.equal(written.length, 0)
    await main.locator('.ac-steps-bar').getByRole('button', { name: 'Bestätigen' }).click()
    await says('Wir lesen alpenrad.example')
    await says('Höchstens 0,01 €')
    assert.ok(await button('Team starten').isEnabled())
    await screens('reading')
    release()
    await field.waitFor()
    assert.equal(await field.inputValue(), summary)
    await says('Bezahlt: 0,01 €')
    assert.equal(written.length, 1)
    assert.deepEqual(
      { ...written[0], request: null },
      {
        selection: { policy: 'auto' },
        language: 'de',
        maximumCents: 1,
        automatic: true,
        request: null,
        source: { kind: 'stored' },
      },
    )
    await screens('filled')
    await button('Weitere Infos hinzufügen').click()
    await screens('filled-more')

    // Another page about the company adds to the text and keeps what is there.
    await field.fill('Wir reparieren auch alte Räder.')
    state.result = { status: 'ready', text: 'Die Werkstatt besteht seit 1998.' }
    await main.getByLabel('Adresse einer Seite über deine Firma').fill('alpenrad.example/ueber-uns')
    await button('Infos holen').click()
    await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('1998'))
    const together = 'Wir reparieren auch alte Räder.\n\nDie Werkstatt besteht seit 1998.'
    assert.equal(await field.inputValue(), together)
    await says('Bezahlt: 0,02 €')
    assert.equal(written[1]?.automatic, false)
    assert.deepEqual(written[1]?.source, { kind: 'address', url: 'alpenrad.example/ueber-uns' })

    // A failed start keeps the text. The next one confirms exactly that text.
    state.refuse = true
    await button('Team starten').click()
    await main.getByRole('alert').first().waitFor()
    assert.equal(agents.length, 0)
    assert.equal(await field.inputValue(), together)
    // Confirmed, but the team was not saved. The text stays on screen.
    state.refuse = false
    state.refuseTeam = true
    await button('Team starten').click()
    await main.getByRole('alert').first().waitFor()
    assert.equal(await field.inputValue(), together)
    assert.equal(confirmed.length, 1)
    state.refuseTeam = false
    await button('Team starten').click()
    await gone()
    assert.equal(new Set(confirmed.map(({ documentId }) => documentId)).size, 1)
    assert.deepEqual(
      confirmed.map(({ text }) => text),
      [together, together],
    )
    assert.equal(agents.length, 5)
    // No second confirmation: neither an analysis task nor its price.
    assert.equal(analyses, 0)
    assert.equal(await dialog.count(), 0)

    // A text nobody saw is not confirmed. The team then reads the website itself.
    await show({ wait: new Promise<void>(() => {}) })
    await says('Wir lesen alpenrad.example')
    await button('Team starten').click()
    await dialog.getByText('Firmenprofil', { exact: true }).waitFor()
    assert.deepEqual([confirmed.length, analyses], [0, 1])
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await gone()

    // Too little found: the person chooses where the information comes from.
    await show({ result: { status: 'little' } })
    await says(/^Auf alpenrad\.example haben wir zu wenig/)
    await main.getByLabel('Adresse einer Seite über deine Firma').waitFor()
    await screens('little')
    state.result = { status: 'unreachable' }
    await main.getByLabel('Adresse einer Seite über deine Firma').fill('alpenrad.example/weg')
    await button('Infos holen').click()
    await says('Die Seite lässt sich nicht lesen. Prüfe die Adresse.')
    await button('Text').click()
    await main.getByLabel('Was macht deine Firma?').pressSequentially('Wir reparieren Räder.')
    await screens('little-text')
    await button('Team starten').click()
    await gone()
    assert.equal(confirmed[0]?.text, 'Wir reparieren Räder.')

    // An answer nobody expects is the same as too little. The team still starts.
    await expectInvalidResponse(page, /"endpoint":"brief".*invalid_type/, async () => {
      await show({ broken: true, offer: { ...offer, stored: false, automatic: false } })
      await button('Text').waitFor()
    })
    assert.ok(await button('Team starten').isEnabled())
    await screens('broken')
    await button('Team starten').click()
    await dialog.getByText('Firmenprofil', { exact: true }).waitFor()
    assert.deepEqual([confirmed.length, agents.length, analyses], [0, 5, 1])
    assert.equal(written.length, 0)

    // A document stays a document and also fills the empty text.
    await show({ result: { status: 'little' } })
    await button('Unterlage').click()
    await main.getByText('Datei auswählen').waitFor()
    await screens('little-file')
    state.result = { status: 'ready', text: summary }
    await main.locator('input[type=file]').setInputFiles({
      name: 'angebot.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Wir pflegen Gärten.'),
    })
    await field.waitFor()
    assert.deepEqual(written.at(-1)?.source, { kind: 'document', text: 'Wir pflegen Gärten.' })
    await says('angebot.md')
    await button('Team starten').click()
    await gone()
    assert.equal(notes.length, 1)
    assert.equal(confirmed[0]?.text, summary)

    // Reading a file does not itself buy a summary.
    for (const name of ['Preise.pdf', 'Preise.docx']) {
      await show({ offer: { ...offer, stored: false, automatic: false } })
      await button('Unterlage').click()
      const input = main.locator('input[type=file]')
      assert.match((await input.getAttribute('accept')) ?? '', /\.pdf,\.docx/)
      await input.setInputFiles({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('Beispiel'),
      })
      await says(name)
      assert.equal(written.length, 0)
      await button('Infos holen').click()
      await field.waitFor()
      assert.deepEqual(written[0]?.source, { kind: 'document', text: 'Versand ab 5 Euro.' })
    }

    const upload = (name: string, text = 'Beispiel') =>
      main
        .locator('input[type=file]')
        .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) })
    // A document removed while the next one is read stays removed.
    await show({ offer: { ...offer, stored: false, automatic: false } })
    await button('Unterlage').click()
    await upload('Alt.pdf')
    await says('Alt.pdf')
    const reading = Promise.withResolvers<void>()
    state.reading = reading.promise
    await upload('Neu.pdf')
    await button('Alt.pdf entfernen').click()
    await main.getByText('Alt.pdf').waitFor({ state: 'detached' })
    reading.resolve()
    await says('Neu.pdf')
    assert.equal(await main.getByText('Alt.pdf').count(), 0)

    // Words typed while a document is summarized stay, and its summary joins them.
    await show({ result: { status: 'little' } })
    await button('Unterlage').click()
    const summing = Promise.withResolvers<void>()
    Object.assign(state, { wait: summing.promise, result: { status: 'ready', text: summary } })
    // The limit of a document falls into the middle of an emoji.
    await upload('lang.md', 'a'.repeat(11_999) + '🌿 und mehr')
    await says('lang.md')
    await button('Text').click()
    await main.getByLabel('Was macht deine Firma?').pressSequentially('Wir verleihen auch Räder.')
    summing.resolve()
    await field.waitFor()
    assert.equal(await field.inputValue(), 'Wir verleihen auch Räder.\n\n' + summary)
    assert.deepEqual(written.at(-1)?.source, { kind: 'document', text: 'a'.repeat(11_999) })

    // A dearer call waits for a click and names its price first.
    await show({ offer: { ...offer, maximumCents: 7, automatic: false } })
    await says('Wir können alpenrad.example lesen und den Text für dich schreiben.')
    assert.equal(written.length, 0)
    await screens('offer')
    await button('Infos holen').click()
    await field.waitFor()
    assert.deepEqual([written[0]?.automatic, written[0]?.maximumCents], [false, 7])

    // In the Cloud the balance pays, so even a document waits for the button.
    const cloud = { ...offer, maximumCents: 4, automatic: false, balance: 'enough' as const }
    await show({ offer: { ...cloud, stored: false }, result: { status: 'ready', text: summary } })
    await button('Unterlage').click()
    await main.locator('input[type=file]').setInputFiles({
      name: 'angebot.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Wir pflegen Gärten.'),
    })
    await says('angebot.md')
    await says('Höchstens 0,04 €')
    await screens('cloud-file')
    assert.equal(written.length, 0)
    await button('Infos holen').click()
    await field.waitFor()
    assert.deepEqual(written[0]?.source, { kind: 'document', text: 'Wir pflegen Gärten.' })
    // With too little balance the price stays and the team can still start.
    await show({ offer: { ...cloud, balance: 'short' } })
    await says('Höchstens 0,04 €. Dein Guthaben reicht dafür nicht.')
    assert.ok(await button('Infos holen').isDisabled())
    assert.ok(await button('Team starten').isEnabled())
    await screens('cloud-short')
    assert.equal(written.length, 0)

    // The own AI is used up. Nothing else steps in, until somebody asks for the balance.
    await show({ ai: 'limit', wallet: true, offer: { ...cloud, balance: 'enough' } })
    await says('Kontingent aufgebraucht')
    assert.equal(await main.getByRole('button', { name: 'Infos holen' }).count(), 0)
    await screens('own-ai')
    await button('Mit Guthaben').click()
    await says('Höchstens 0,04 €')
    assert.equal(written.length, 0)
    await button('Doch mit Claude').click()
    await says('Kontingent aufgebraucht')

    // Without a model nothing is read before the start.
    await show({ models: false, offer: null })
    await says('Dein Team liest alpenrad.example nach dem Start selbst.')
    assert.equal(await button('Website').count(), 0)
    await main.getByLabel('Was macht deine Firma?').waitFor()
    await screens('later')
    assert.equal(written.length, 0)

    // A confirmed profile is never written over. Hints stay possible.
    await show({ profile: { id: randomUUID(), version: 3, updatedAt: 1 } })
    await main.getByLabel('Ziele und Hinweise').waitFor()
    assert.equal(await field.count(), 0)
    assert.equal(written.length, 0)

    // Kept on the server, with an amount the provider did not confirm.
    await show({ text: summary, paid: { cents: 2, exact: false } }, { locale: 'en' })
    await main.getByLabel('Summary of your website').waitFor()
    await says('Paid: at most €0.02')
    assert.equal(written.length, 0)
    await screens('english')

    // The same call in the jobs list and its receipt.
    const operationId = randomUUID()
    const order = Order.parse({
      ...{ operationId, workspaceId, createdAt: 1_766_500_000_000, mine: true, origin: 'automatic' },
      ...{ kind: 'companyBrief', status: 'completed' },
      detail: {
        ...{ channel: 'brief', source: 'stored', result: 'ready', priceVersion: null },
        ...{ maximumCents: 2, chargedCents: 1, finishedAt: 1_766_500_004_000 },
      },
    })
    await show({}, { orders: [order] })
    await says(/Automatisch/)
    await screens('job')
    await main
      .getByRole('button', { name: /Text über die Firma/ })
      .first()
      .click()
    await dialog.getByText('Budgetverbrauch').first().waitFor()
    await dialog.getByText('0,01 €').first().waitFor()
    await screens('receipt')
    // Paid from the balance, the receipt also names what came back.
    const paid = Order.parse({
      ...order,
      ...{
        origin: 'manual',
        detail: { ...order.detail, priceVersion: 1, maximumCents: 4, chargedCents: 2 },
      },
    })
    await show({}, { orders: [paid] })
    await main
      .getByRole('button', { name: /Text über die Firma/ })
      .first()
      .click()
    await dialog.getByText('0,02 €').first().waitFor()
    await dialog.getByText('0,04 €').first().waitFor()
    await screens('receipt-cloud')
  })
})
