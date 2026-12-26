import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { AxeBuilder } from '@axe-core/playwright'
import { AgentsView } from '@crawlfoundry/contracts/agents'
import { Stored, type Profile } from '@crawlfoundry/contracts/documents'
import { verifyLayout } from './checks.ts'
import { withComponent } from './component-page.ts'

const [workspaceId, organizationId, analysis, profileId, goalId] = Array.from({ length: 5 }, () =>
  randomUUID(),
) as [string, string, string, string, string]
// The real hint, dialog, query hooks and HTTP client. Only the server is played.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider,useQueryClient} from '@tanstack/react-query'
  import {PageContext} from './context.ts'
  import {translator} from './messages.ts'
  import {workspaceApi} from './api.ts'
  import {useState} from 'react'
  import {CompanyDialog,CompanyHint,CompanyProposal} from './company-profile.tsx'
  import {useCompany} from './company-profile-api.ts'
  const place={workspaceId:'${workspaceId}',organizationId:'${organizationId}',accessRevision:'one',revision:1}
  const snapshot={generation:1}
  // Like the page around it: the hint is held back while nothing can be read.
  function Hint({held}) {
    const company=useCompany().data?.company
    return <CompanyHint hidden={held&&!company?.proposal} start={id=>{window.started=id}}/>
  }
  // Like the knowledge page, which holds the dialog.
  function Alone() {
    const [company,review]=useState()
    return <><CompanyProposal open={review}/>
      {company&&<CompanyDialog company={company} close={()=>review()} start={()=>{}}/>}</>
  }
  function Page({locale,held,alone}) {
    const site={...place,modules:alone?['knowledge']:['knowledge','agents']}
    const cache=useQueryClient()
    const feed={getSnapshot:()=>snapshot,refresh:()=>void cache.invalidateQueries(),restart:()=>{window.restarted=true}}
    return <PageContext.Provider value={{data:{identity:{session:'test'}},site,generation:1,locale,path:'/action',search:{},
      t:translator(locale),feed,client:workspaceApi('test',site)}}>
      <main id="main" className="stack"><h1>{alone?'Wissen':'Action Center'}</h1>{alone?<Alone/>:<Hint held={held}/>}</main>
    </PageContext.Provider>
  }
  let key=0
  const root=createRoot(document.getElementById('root'))
  window.addEventListener('show',({detail})=>{
    document.documentElement.dataset.theme=detail.theme
    document.documentElement.lang=detail.locale
    window.started=window.restarted=undefined
    root.render(<QueryClientProvider client={new QueryClient()} key={++key}><Page {...detail}/></QueryClientProvider>)
  })
`
const page1 = 'https://alpenrad.example/e-bikes'
const first = {
  statements: [
    {
      field: 'brand',
      text: 'Alpenrad',
      sources: [{ source: 'site_pages', ref: 'https://alpenrad.example/', quote: 'Alpenrad Rosenheim' }],
    },
    {
      field: 'offer',
      text: 'Fahrräder und E-Bikes',
      sources: [{ source: 'site_pages', ref: page1, quote: 'E-Bikes <b>kaufen</b>' }],
    },
  ],
  questions: [
    { field: 'audience', text: 'Wer kauft am häufigsten bei dir?' },
    { field: 'tone', text: 'Sprichst du Kunden mit Du oder Sie an?' },
  ],
}
const saved: Profile = {
  kind: 'profile',
  brand: 'Alpenrad',
  offer: 'Fahrräder',
  audience: 'Pendler',
  tone: null,
}

await test('a person sees why the plan waits, confirms their own text or learns what follows', async () => {
  const css = await build({
    entryPoints: ['packages/ui/src/theme.css', 'apps/web/src/company-profile.css'].map((p) =>
      resolve(p),
    ),
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    const fresh = {
      missing: false,
      canManage: true,
      team: true,
      working: false,
      profile: null as { version: number } | null,
      goal: null as string | null,
      proposal: null as { id: string; changedSince: boolean; body: unknown } | null,
      rejectedAt: null as number | null,
      refuse: 0,
    }
    let state = { ...fresh }
    let sent: Record<string, unknown>[] = []
    let analyses = 0
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      const refuse = (status: number, error: string) =>
        route.fulfill({ status, json: { error, requestId: randomUUID() } })
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="de"><title>Action Center</title><meta name="viewport" content="width=device-width"><body><div id="root"></div>',
        })
      if (path.endsWith('/company/analysis')) {
        analyses++
        return route.fulfill({ json: { status: 'same', packageId: analysis } })
      }
      if (path.endsWith('/company/decision')) {
        const body = request.postDataJSON() as Record<string, unknown>
        sent.push(body)
        if (state.refuse) return refuse(state.refuse, state.refuse === 409 ? 'conflict' : 'not_found')
        const accept = body.decision === 'accept'
        state.proposal = null
        if (accept) state.profile = { version: (state.profile?.version ?? -1) + 1 }
        else state.rejectedAt = 5
        return route.fulfill({
          json: { status: accept ? 'accepted' : 'rejected', profileVersion: accept ? 0 : null },
        })
      }
      if (path.endsWith('/company')) {
        if (state.missing) return refuse(404, 'not_found')
        return route.fulfill({
          json: {
            workspaceId,
            canManage: state.canManage,
            stamp: null,
            profile: state.profile && { id: profileId, version: state.profile.version, updatedAt: 1 },
            goal: state.goal && { id: goalId, version: 2, title: 'Ziele 2027', content: state.goal },
            proposal: state.proposal && { createdAt: 1, packageId: analysis, ...state.proposal },
            accepted: null,
            rejectedAt: state.rejectedAt,
            analysis,
            outdated: [],
          },
        })
      }
      if (path.endsWith('/documents/profile/' + profileId))
        return route.fulfill({
          json: Stored.parse({
            workspaceId,
            id: profileId,
            kind: 'profile',
            title: 'Unser Profil',
            createdAt: 1,
            updatedAt: 1,
            version: state.profile?.version ?? 0,
            body: saved,
          }),
        })
      if (path.endsWith('/agents'))
        return route.fulfill({
          json: AgentsView.parse({
            organizationId,
            channel: 'selfhost',
            canManage: true,
            environment: { organizationId, kind: 'crawlfoundry', revision: 0, changedAt: null },
            models: [],
            agents: state.team
              ? [
                  {
                    agentId: randomUUID(),
                    organizationId,
                    workspaceId: null,
                    type: 'strategist',
                    role: 'strategist',
                    name: null,
                    instructions: '',
                    workTypes: [],
                    pace: 'daily',
                    state: 'active',
                    pausedBy: null,
                    budgetCents: 500,
                    model: { policy: 'auto' },
                    revision: 1,
                    createdAt: 1,
                    removedAt: null,
                    monthUsedCents: 0,
                    lastRunAt: null,
                    nextStartAt: null,
                  },
                ]
              : [],
          }),
        })
      if (path.endsWith('/tasks'))
        return route.fulfill({
          json: {
            workspaceId,
            tasks: [
              {
                packageId: analysis,
                requester: { kind: 'user', mine: true },
                briefVersion: 0,
                steps: { count: 0, handedBack: 0 },
                lane: state.working ? 'working' : 'planned',
              },
            ],
          },
        })
      errors.push(path)
      await route.abort()
    })
    await page.goto('http://127.0.0.1/')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()

    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    const hint = main.locator('.fp-hint')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const answer = (name: string) => dialog.getByRole('button', { name, exact: true })
    const says = (text: string) => page.getByText(text, { exact: true }).waitFor()
    const show = async (
      next: Partial<typeof fresh> = {},
      locale = 'de',
      theme = 'light',
      held = false,
      alone = false,
    ) => {
      state = { ...fresh, ...next }
      sent = []
      analyses = 0
      await page.evaluate((detail) => dispatchEvent(new CustomEvent('show', { detail })), {
        locale,
        theme,
        held,
        alone,
      })
      await page.waitForLoadState('networkidle')
    }
    const screens = async (name: string) => {
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, name + ' ' + width)
        await page.screenshot({
          path: '.agent-work/staging/browser/company-' + name + '-' + width + '.png',
        })
      }
      // The shared page has no context of its own, which the default mode needs for frames.
      const { violations } = await new AxeBuilder({ page })
        .setLegacyMode()
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      assert.deepEqual(
        violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
        [],
      )
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    const proposal = { id: randomUUID(), changedSince: false, body: first }

    // An older server, no team or a confirmed profile: nothing is waiting.
    for (const quiet of [{ missing: true }, { team: false }, { profile: { version: 0 } }]) {
      await show(quiet)
      assert.equal(await hint.count(), 0)
      assert.equal(await page.evaluate(() => 'restarted' in window && window.restarted), undefined)
    }

    // Before the analysis the hint names the reason and only opens the usual start.
    await show()
    await says('Dein Stratege kennt deine Firma noch nicht')
    await screens('start')
    await button('Website analysieren').click()
    await page.waitForFunction((id) => 'started' in window && window.started === id, analysis)
    assert.equal(analyses, 1)
    await show({ canManage: false })
    await says('Dein Stratege kennt deine Firma noch nicht')
    assert.equal(await hint.getByRole('button').count(), 0)
    await show({ working: true })
    await says('Dein Stratege liest gerade deine Website')
    assert.equal(await hint.getByRole('button').count(), 0)

    // The person answers what is missing. Their own goal wins over the proposal.
    const goals = {
      field: 'goals',
      text: 'Mehr Verkäufe',
      sources: [{ source: 'site_pages', ref: page1, quote: 'Jetzt kaufen' }],
    }
    await show({
      proposal: { ...proposal, body: { ...first, statements: [...first.statements, goals] } },
      goal: 'Mehr Anfragen für die Werkstatt',
    })
    await says('Dein Stratege wartet auf dich')
    await screens('waiting')
    await button('Firmenprofil prüfen').click()
    await dialog.getByText('Ziele: Mehr Anfragen für die Werkstatt', { exact: true }).waitFor()
    assert.equal(await dialog.getByText('Mehr Verkäufe').count(), 0)
    await dialog.getByRole('heading', { name: 'Firmenprofil', exact: true }).waitFor()
    await screens('review')
    await answer('Bestätigen').click()
    assert.equal(sent.length, 0, 'the audience is required')
    await dialog.getByLabel('Zielgruppe').fill('Pendler und Familien')
    await dialog.getByText('Angaben ändern und Fundstellen ansehen').click()
    await dialog.getByText('1 Fundstelle').nth(1).click()
    // Text of the website stays text.
    await dialog.getByText('„E-Bikes <b>kaufen</b>“', { exact: true }).waitFor()
    await dialog.getByLabel('Angebot').fill('E-Bikes und Werkstatt')
    await screens('review-open')
    await answer('Bestätigen').click()
    await says('Das Firmenprofil ist bestätigt')
    assert.equal(sent.length, 1)
    assert.deepEqual(
      { ...sent[0], documentId: undefined },
      {
        decision: 'accept',
        proposalId: proposal.id,
        documentId: undefined,
        version: null,
        title: 'Alpenrad',
        profile: {
          kind: 'profile',
          brand: 'Alpenrad',
          offer: 'E-Bikes und Werkstatt',
          audience: 'Pendler und Familien',
          tone: null,
        },
        goal: null,
      },
    )
    await screens('confirmed')
    await answer('Fertig').click()
    assert.equal(await dialog.count(), 0)
    assert.equal(await hint.count(), 0)

    // Held back by its page, the hint is gone. The answer to a decision stays.
    await show({}, 'de', 'light', true)
    assert.equal(await hint.count(), 0)
    await show({ proposal }, 'de', 'light', true)
    await button('Firmenprofil prüfen').click()
    await dialog.getByLabel('Zielgruppe').fill('Pendler')
    await answer('Bestätigen').click()
    await says('Das Firmenprofil ist bestätigt')
    assert.equal(await hint.count(), 0)

    // Changing the goal keeps the note it belongs to.
    await show({ proposal, goal: 'Mehr Anfragen' })
    await button('Firmenprofil prüfen').click()
    await dialog.getByLabel('Zielgruppe').fill('Pendler')
    await dialog.getByText('Angaben ändern und Fundstellen ansehen').click()
    await dialog.getByLabel('Ziele (optional)').fill('Mehr Buchungen')
    await answer('Bestätigen').click()
    await says('Das Firmenprofil ist bestätigt')
    assert.deepEqual(sent[0]?.goal, {
      documentId: goalId,
      version: 2,
      title: 'Ziele 2027',
      content: 'Mehr Buchungen',
    })

    // A refusal says what follows, in the dialog and later above the plan.
    await show({ proposal })
    await button('Firmenprofil prüfen').click()
    await answer('Ablehnen').click()
    await dialog.getByLabel('Was stimmt nicht? (optional)').fill('Wir verkaufen nicht online')
    await screens('reject')
    await answer('Ablehnen').click()
    await says('Der Vorschlag ist abgelehnt')
    assert.deepEqual(sent, [
      { decision: 'reject', proposalId: proposal.id, note: 'Wir verkaufen nicht online' },
    ])
    await screens('rejected')
    assert.equal(analyses, 0, 'a refusal starts nothing')
    await answer('Neu analysieren').click()
    await page.waitForFunction((id) => 'started' in window && window.started === id, analysis)
    assert.equal(await dialog.count(), 0)
    await says('Es gibt noch kein bestätigtes Firmenprofil')
    await screens('refused')

    // A newer state saves nothing and never throws the typed text away unasked.
    await show({ proposal, refuse: 409 })
    await button('Firmenprofil prüfen').click()
    await dialog.getByLabel('Zielgruppe').fill('Pendler')
    await answer('Bestätigen').click()
    await says('Inzwischen gibt es einen neueren Stand. Es wurde nichts gespeichert.')
    assert.equal(await dialog.getByLabel('Zielgruppe').inputValue(), 'Pendler')
    await screens('conflict')
    const newer = { ...first, questions: [{ field: 'audience', text: 'Wen berätst du?' }] }
    state.proposal = { ...proposal, id: randomUUID(), body: newer }
    state.refuse = 0
    await answer('Neuen Stand laden').click()
    await dialog.getByPlaceholder('Wen berätst du?').waitFor()

    // A change shows the old text. The confirmed profile stays valid either way.
    const change = {
      ...proposal,
      changedSince: true,
      body: { statements: [first.statements[1]], questions: [] },
    }
    await show({ profile: { version: 3 }, proposal: change })
    await says('Dein Stratege möchte das Firmenprofil ändern')
    await button('Firmenprofil prüfen').click()
    await dialog.getByText('Bisher: Fahrräder', { exact: true }).waitFor()
    assert.equal(await dialog.getByLabel('Zielgruppe').isVisible(), false)
    await screens('change')
    await answer('Bestätigen').click()
    await says('Das Firmenprofil ist bestätigt')
    assert.deepEqual(sent[0], {
      decision: 'accept',
      proposalId: proposal.id,
      documentId: profileId,
      version: 3,
      title: 'Unser Profil',
      profile: { ...saved, offer: 'Fahrräder und E-Bikes' },
      goal: null,
    })
    await show({ profile: { version: 3 }, proposal: change })
    await button('Firmenprofil prüfen').click()
    await answer('Ablehnen').click()
    await answer('Ablehnen').click()
    await says('Das bisherige Firmenprofil bleibt gültig. Deine Agenten arbeiten damit weiter.')
    assert.equal(await answer('Neu analysieren').count(), 0)

    // Without the right to confirm the proposal can only be read.
    await show({ proposal, canManage: false })
    await button('Vorschlag ansehen').click()
    await says('Bestätigen kann, wer diese Website verwaltet.')
    assert.equal(await dialog.getByRole('textbox').count(), 0)
    assert.equal(await answer('Bestätigen').count(), 0)
    await screens('read')

    await show({ proposal }, 'en', 'dark')
    await button('Review company profile').click()
    await says('This is how your agents understand your company. Is it right?')
    await screens('english-dark')

    // Without the area Agents an agent connected from outside still sends a proposal.
    const outside = (next: Partial<typeof fresh>, locale = 'de', theme = 'light') =>
      show(next, locale, theme, false, true)
    await outside({})
    assert.equal(await hint.count(), 0)
    await outside({ profile: { version: 3 }, proposal: change })
    await says('Vorschlag für das Firmenprofil')
    await screens('outside')
    await button('Firmenprofil prüfen').click()
    await says('Ein Agent hat etwas Neues gefunden. Soll das Profil so angepasst werden?')
    await answer('Bestätigen').click()
    await says('Das Firmenprofil ist bestätigt')
    await screens('outside-confirmed')
    await answer('Fertig').click()
    assert.equal(await hint.count(), 0)
    // A first profile nobody accepts: there is no strategist who could try again.
    await outside({ proposal })
    await button('Firmenprofil prüfen').click()
    await answer('Ablehnen').click()
    await answer('Ablehnen').click()
    await says('Der Vorschlag ist abgelehnt')
    assert.equal(await answer('Neu analysieren').count(), 0)
    assert.equal(analyses, 0)
    await outside({ proposal, canManage: false }, 'en', 'dark')
    await says('Proposal for the company profile')
    await button('View proposal').click()
    assert.equal(await dialog.getByRole('textbox').count(), 0)
    await screens('outside-read')
  })
})
