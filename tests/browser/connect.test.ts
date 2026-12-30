// Crawl Foundry Connect on both sides: the operator of an installation and the payer.
// Invented answers, no server. The flow with a database: tests/db/connect-installation.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { ConnectAction, ConnectView } from '@crawlfoundry/contracts/connect-installation'
import type { ConnectedInstallation, PairDecision } from '@crawlfoundry/contracts/connect-link'
import { withComponent } from './component-page.ts'

const session = 'a'.repeat(64)
const org = randomUUID(),
  other = randomUUID(),
  request = randomUUID(),
  link = randomUUID()
const now = Date.now()

const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {toPath} from './paths.ts'
  import {addressBook} from './address-book.ts'
  import {useConnect} from './connect-api.ts'
  import {AdminConnect} from './admin-connect.tsx'
  import {ConnectRequestPage} from './connect-request.tsx'
  import {ConnectedPanel} from './connect-installations.tsx'
  import {useConnectReturn} from './connect-return.tsx'
  const ConnectReturn = props => useConnectReturn(props)
  const root=createRoot(document.getElementById('root'))
  const organization={organizationId:'${org}',name:'Studio Nord',accessRevision:'${session}',
    revision:'${session}',role:'owner',scope:'all',level:'manage',billing:true,solo:false,slug:'studio-nord'}
  const data={identity:{subject:'one',name:'Rhea Kern',session:'${session}'},sites:[],
    directory:{organizations:[organization],operator:true,canCreate:false}}
  const feed={getSnapshot:()=>({generation:1}),fail(error){throw error},restart(){},refresh(){},subscribe:()=>()=>{}}
  const shell={t:translator('de'),linked:false,locale:'de',dark:false,toggleTheme(){},toggleLocale(){}}
  const page={...shell,feed,data,generation:1,connected:true,demo:false,sellsConnect:true,formerConnect:false,path:'/betreiber',search:{},
    go(){},openSite(){},href:(path,search)=>toPath(path,search??{},addressBook(data,0)).href}
  const Installation=()=><AdminConnect connect={useConnect()}/>
  let key=0
  window.addEventListener('show',({detail})=>root.render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})} key={++key}>
      <SessionContext.Provider value={page}>
        {detail==='installation'?<Installation/>:detail==='request'
          ?<ConnectRequestPage id="${request}" shell={shell} feed={feed} data={data}/>
          :detail==='payer'?<ConnectedPanel organization={organization}/>
          :<ConnectReturn {...page} view={{organization}} search={detail==='topup'?{connect:'${link}'}:{}}/>}
      </SessionContext.Provider>
    </QueryClientProvider>))
`

await test('connect, set a limit, disconnect, confirm and see the state on a phone', async () => {
  const none: ConnectView = {
    at: now,
    available: true,
    reachable: true,
    attempt: null,
    link: null,
    monthCents: 0,
    waiting: 0,
    organizations: [],
    uses: {},
    sources: {
      data: { source: 'own_key', revision: 0, login: null },
      answers: { source: 'own_key', revision: 0, stored: false },
    },
  }
  const connected: ConnectView = {
    ...none,
    link: {
      id: link,
      payer: 'Studio Nord',
      state: 'active',
      ended: null,
      since: now - 86_400_000,
      contactAt: now,
      availableCents: 0,
      stopped: 'balance',
      fundsUrl: 'https://app.crawlfoundry.com/o/studio-nord/funds',
      monthlyLimit: 10000,
      payerLimit: 10000,
      products: ['organic'],
    },
    organizations: [
      { id: org, name: 'Studio Nord', limit: 10000, revision: 1, usedCents: 0 },
      { id: other, name: 'Studio Süd', limit: null, revision: 0, usedCents: 0 },
    ],
    sources: {
      data: { source: 'connect', revision: 1, login: null },
      answers: { source: 'connect', revision: 1, stored: false },
    },
  }
  const item: ConnectedInstallation = {
    id: link,
    label: 'seo.studio-nord.example',
    origin: 'https://seo.studio-nord.example',
    state: 'paused',
    monthlyLimit: 10000,
    dailyLimit: null,
    seenAt: now,
    since: now,
    monthCents: 0,
  }
  let view = none
  const actions: ConnectAction[] = []
  const decisions: PairDecision[] = []
  let faster = false
  let renews: string | null = null
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(20_000)
    await page.route('**/*', async (route) => {
      const call = route.request(),
        path = new URL(call.url()).pathname,
        posted = call.method() === 'POST'
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="de"><title>Connect</title><body><div id="root"></div>',
        })
      if (path.endsWith('/connect/orders')) return route.fulfill({ json: { items: [] } })
      if (path === '/api/v1/operator/connect') {
        if (!posted) return route.fulfill({ json: view })
        const action = call.postDataJSON() as ConnectAction
        actions.push(action)
        if (action.action === 'start')
          view = { ...none, attempt: { url: 'http://cf.test/#asked', expiresAt: now + 3_600_000 } }
        if (action.action === 'collect') view = connected
        if (action.action === 'share')
          view = {
            ...view,
            organizations: view.organizations.map((o) =>
              o.id === action.organizationId
                ? { ...o, limit: action.cents, revision: o.revision + 1 }
                : o,
            ),
          }
        if (action.action === 'end')
          view = { ...connected, link: { ...connected.link!, state: 'ended', ended: 'installation' } }
        return route.fulfill({ json: { issue: null, view } })
      }
      if (path.endsWith('/connect-requests/' + request)) {
        if (posted) {
          const decision = call.postDataJSON() as PairDecision
          decisions.push(decision)
          return route.fulfill({
            json: { state: faster ? 'decided' : decision.approve ? 'approved' : 'denied' },
          })
        }
        return route.fulfill({
          json: {
            id: request,
            origin: item.origin,
            createdAt: now,
            expiresAt: now + 3_600_000,
            state: 'open',
            renews,
          },
        })
      }
      if (path.endsWith(`/installations/${link}/origin`))
        return route.fulfill({ json: { origin: item.origin } })
      if (path.endsWith('/installations'))
        return route.fulfill({ json: { at: now, stopped: 'held', items: [item] } })
      if (path.endsWith('/header-balance'))
        return route.fulfill({
          json: { organizationId: org, balance: { source: 'wallet', availableCents: 500 } },
        })
      return route.abort()
    })
    await page.goto('http://cf.test/')
    await mount()
    const show = (detail: string) =>
      page.evaluate((what) => window.dispatchEvent(new CustomEvent('show', { detail: what })), detail)
    const button = (name: string | RegExp) => page.getByRole('button', { name })
    const dialog = page.getByRole('dialog')

    await show('installation')
    await button('Mit Crawl Foundry verbinden').click()
    // The page asks by itself until the payer has decided.
    await page.getByText('Kein Guthaben bei Crawl Foundry').waitFor()
    // The way to the balance leads to the other installation with a plain click.
    await page.route('https://app.crawlfoundry.com/**', (route) => route.fulfill({ status: 204 }))
    const left = page.waitForRequest('https://app.crawlfoundry.com/o/studio-nord/funds')
    await page.getByRole('link', { name: 'Aufladen', exact: true }).first().click()
    await left
    assert.deepEqual(actions.map((a) => a.action).slice(0, 2), ['start', 'collect'])
    await button('Limit ändern').first().click()
    await dialog.getByLabel('Höchstens im Monat, in Euro').fill('25')
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await dialog.waitFor({ state: 'detached' })
    // Saving an untouched form must never turn missing access into a zero-euro grant.
    const share = button('Freigabe für Studio Süd')
    const save = dialog.getByRole('button', { name: 'Speichern' })
    const measure = dialog.getByRole('radio', { name: /Nur Messung/ })
    await page.getByText('Keine Freigabe').waitFor()
    await share.click()
    await dialog.getByText(/für jede Website einzeln bestätigen/).waitFor()
    assert.equal(await dialog.getByRole('radio', { checked: true }).count(), 0)
    assert.ok(await save.isDisabled())
    await dialog.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit())
    assert.ok(!actions.some((a) => a.action === 'share'))
    await measure.check()
    await save.click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByText('Nur Messung', { exact: true }).waitFor()
    await share.click()
    assert.ok(await measure.isChecked())
    await dialog.getByRole('radio', { name: /Messung und Käufe/ }).check()
    await dialog.getByLabel('Höchstens im Monat, in Euro').fill('15')
    await save.click()
    await dialog.waitFor({ state: 'detached' })
    await button('Trennen').click()
    await dialog.getByText(/für alle Websites dieser Installation/).waitFor()
    await dialog.getByText(/Trennst du die Verbindung offline/).waitFor()
    await dialog.getByRole('button', { name: 'Trennen' }).click()
    await button('Wieder verbinden').waitFor()
    // While the balance is empty the page also asks for the current state.
    assert.deepEqual(actions.filter((a) => a.action !== 'refresh').slice(2), [
      { action: 'limit', link, cents: 2500 },
      { action: 'share', link, organizationId: other, revision: 0, cents: 0 },
      { action: 'share', link, organizationId: other, revision: 1, cents: 1500 },
      { action: 'end', link },
    ])

    // A used up limit names itself and offers no payment.
    view = { ...connected, link: { ...connected.link!, availableCents: 5000, stopped: 'month' } }
    await show('installation')
    await page.getByText('Monatslimit verbraucht').waitFor()
    assert.equal(await page.locator('.cn-trouble a').count(), 0)

    // Crawl Foundry sells nothing now. That is neither a missing payment nor a task.
    view = { ...connected, link: { ...connected.link!, availableCents: 5000, stopped: 'sales' } }
    await show('installation')
    await page.getByText('Crawl Foundry verkauft gerade keine Daten').waitFor()
    assert.equal(await page.locator('.cn-trouble a').count(), 0)

    // From the top-up page back, also after the page of the payment provider.
    for (const from of ['topup', 'returned']) {
      await show(from)
      const back = page.getByRole('link', { name: 'Zurück zur Installation' })
      await back.waitFor()
      assert.ok((await back.getAttribute('href'))?.startsWith(item.origin + '/'))
    }

    // The address of the asking installation stands above every decision.
    await show('request')
    await page.getByText('seo.studio-nord.example', { exact: true }).waitFor()
    assert.equal(await page.getByText(/Die neue Kopplung beendet/).count(), 0)
    await button('Verbinden').click()
    await page.getByRole('link', { name: 'Zurück zur Installation' }).waitFor()
    assert.deepEqual(decisions, [
      { approve: true, label: 'seo.studio-nord.example', monthlyLimit: 10000, dailyLimit: null },
    ])

    // Somebody else was faster: there is a way back, but nothing left to decide.
    faster = true
    renews = org
    await show('request')
    await page.getByText(/Die neue Kopplung beendet.*für alle Websites/).waitFor()
    await page.getByText(/Bereits lokal abgerufene Berichte bleiben erhalten/).waitFor()
    await button('Verbinden').click()
    await page.getByText('Darüber hat schon jemand entschieden.').waitFor()
    await page.getByRole('link', { name: 'Zurück zur Installation' }).waitFor()
    for (const name of ['Verbinden', 'Abbrechen', 'Ändern']) assert.equal(await button(name).count(), 0)

    // Without the service the page names the reason and the other way to buy data.
    view = { ...none, available: false }
    await show('installation')
    await page.getByText('Connect ist hier nicht verfügbar').waitFor()
    // The arrow of the page head leads there as well.
    await page
      .getByRole('link', { name: 'Zu den Anbietern' })
      .filter({ hasText: 'Zu den Anbietern' })
      .waitFor()

    await show('payer')
    await button('Bearbeiten: seo.studio-nord.example').waitFor()
    assert.ok(await page.getByText('Käufe angehalten').count())
    // A disputed payment is named, and adding funds is not offered as the way out.
    await page.getByText('Guthaben bei Crawl Foundry gesperrt').waitFor()
    assert.equal(await page.getByText('Aufladen', { exact: true }).count(), 0)
    await button('Bearbeiten: seo.studio-nord.example').click()
    await dialog.getByText(/Die Pause betrifft nur neue Käufe/).waitFor()
    await dialog.getByRole('button', { name: 'Trennen' }).click()
    await dialog.getByText(/Connect löscht die bisherigen Messdaten automatisch/).waitFor()
    await dialog.getByText(/Entferne das bisherige Connect-Skript/).waitFor()
  })
})
