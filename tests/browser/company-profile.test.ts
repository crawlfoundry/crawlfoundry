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
// The real hint, pane, query hooks and HTTP client. Only the server is played.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider,useQueryClient} from '@tanstack/react-query'
  import {PageContext} from './context.ts'
  import {translator} from './messages.ts'
  import {workspaceApi} from './api.ts'
  import {useState} from 'react'
  import {CompanyHint} from './company-profile.tsx'
  import {ProposalSide} from './knowledge-profile.tsx'
  import {useCompany} from './company-profile-api.ts'
  const place={workspaceId:'${workspaceId}',organizationId:'${organizationId}',accessRevision:'one',revision:1}
  const snapshot={generation:1}
  // Like the page around it: the hint is held back while nothing can be read.
  function Hint({held}) {
    const company=useCompany().data?.company
    return <CompanyHint hidden={held&&!company?.proposal} start={id=>{window.started=id}}/>
  }
  // Like the company page, which holds the pane and says what was decided.
  function Pane() {
    const company=useCompany().data?.company
    const [result,end]=useState()
    if (result) return <p>{result}</p>
    return company?.proposal&&<div className="kx stack" data-side=""><div className="kx-body"><div className="kx-grid"/>
      <ProposalSide company={company} close={()=>end('closed')} decided={yes=>end(yes?'accepted':'rejected')}/>
    </div></div>
  }
  function Page({locale,held,pane}) {
    const site={...place,modules:['knowledge','agents']}
    const cache=useQueryClient()
    const feed={getSnapshot:()=>snapshot,refresh:()=>void cache.invalidateQueries(),restart:()=>{window.restarted=true}}
    return <PageContext.Provider value={{data:{identity:{session:'test'}},site,generation:1,locale,path:'/action',search:{},
      t:translator(locale),feed,client:workspaceApi('test',site),go:(path,search)=>{window.went=[path,search]}}}>
      <main id="main" className="stack"><h1>{pane?'Wissen':'Action Center'}</h1>{pane?<Pane/>:<Hint held={held}/>}</main>
    </PageContext.Provider>
  }
  let key=0
  const root=createRoot(document.getElementById('root'))
  window.addEventListener('show',({detail})=>{
    document.documentElement.dataset.theme=detail.theme
    document.documentElement.lang=detail.locale
    window.started=window.restarted=window.went=undefined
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

await test('a person sees why the plan waits, confirms their own text or refuses a proposal', async () => {
  const css = await build({
    entryPoints: [
      'packages/ui/src/theme.css',
      'apps/web/src/company-profile.css',
      'apps/web/src/knowledge-brief.css',
    ].map((p) => resolve(p)),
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
      words: undefined as Profile['words'],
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
            body: { ...saved, ...(state.words && { words: state.words }) },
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
    const pane = page.getByRole('region', { name: /^(Vorschlag der Agenten|Proposal from the agents)$/ })
    const hint = main.locator('.fp-hint')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const answer = (name: string) => pane.getByRole('button', { name, exact: true })
    const says = (text: string) => page.getByText(text, { exact: true }).waitFor()
    const show = async (
      next: Partial<typeof fresh> = {},
      locale = 'de',
      theme = 'light',
      held = false,
      pane = false,
    ) => {
      state = { ...fresh, ...next }
      sent = []
      analyses = 0
      await page.evaluate((detail) => dispatchEvent(new CustomEvent('show', { detail })), {
        locale,
        theme,
        held,
        pane,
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

    // The hint leads to the proposal, held back by its page only while nothing waits.
    const led = () =>
      page.waitForFunction(
        (site) => 'went' in window && JSON.stringify(window.went) === site,
        JSON.stringify(['/wissen', { site: workspaceId, entry: 'proposal' }]),
      )
    await show({}, 'de', 'light', true)
    assert.equal(await hint.count(), 0)
    await show({ proposal }, 'de', 'light', true)
    await says('Dein Stratege wartet auf dich')
    await screens('waiting')
    await button('Firmenprofil prüfen').click()
    await led()
    await show({ proposal, canManage: false })
    await button('Vorschlag ansehen').click()
    await led()
    await show({ rejectedAt: 5 })
    await says('Es gibt noch kein bestätigtes Firmenprofil')
    await screens('refused')
    await button('Neu analysieren').click()
    await page.waitForFunction((id) => 'started' in window && window.started === id, analysis)
    await show({ profile: { version: 3 }, proposal: { ...proposal, changedSince: true } }, 'en', 'dark')
    await says('Your strategist wants to change the company profile')
    await screens('english-dark')

    // The person answers what is missing. Their own goal wins over the proposal.
    const review = (next: Partial<typeof fresh>, locale = 'de', theme = 'light') =>
      show(next, locale, theme, false, true)
    const goals = {
      field: 'goals',
      text: 'Mehr Verkäufe',
      sources: [{ source: 'site_pages', ref: page1, quote: 'Jetzt kaufen' }],
    }
    await review({
      proposal: { ...proposal, body: { ...first, statements: [...first.statements, goals] } },
      goal: 'Mehr Anfragen für die Werkstatt',
    })
    const goal = pane.getByLabel('Ziele (optional)')
    assert.equal(await goal.inputValue(), 'Mehr Anfragen für die Werkstatt')
    assert.equal(await pane.getByText('Mehr Verkäufe').count(), 0)
    assert.equal(await pane.getByText('„Jetzt kaufen“').count(), 0)
    assert.ok(await answer('Übernehmen').isDisabled(), 'the audience is required')
    const audience = pane.getByLabel('Zielgruppe')
    assert.equal(await audience.getAttribute('placeholder'), 'Wer kauft am häufigsten bei dir?')
    await audience.fill('Pendler und Familien')
    // Text of the website stays text.
    await pane.getByText('E-Bikes <b>kaufen</b>', { exact: true }).waitFor()
    await pane.getByLabel('Angebot').fill('E-Bikes und Werkstatt')
    await screens('review')
    await answer('Übernehmen').click()
    await says('accepted')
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

    // Changing the goal keeps the note it belongs to.
    await review({ proposal, goal: 'Mehr Anfragen' })
    await audience.fill('Pendler')
    await goal.fill('Mehr Buchungen')
    await answer('Übernehmen').click()
    await says('accepted')
    assert.deepEqual(sent[0]?.goal, {
      documentId: goalId,
      version: 2,
      title: 'Ziele 2027',
      content: 'Mehr Buchungen',
    })

    // A refusal says what follows and needs no reason.
    await review({ proposal })
    await answer('Ablehnen').click()
    await pane.getByLabel('Was stimmt nicht? (optional)').fill('Wir verkaufen nicht online')
    await pane.getByText(/plant er keine neuen Aufgaben/).waitFor()
    await screens('reject')
    await answer('Ablehnen').click()
    await says('rejected')
    assert.deepEqual(sent, [
      { decision: 'reject', proposalId: proposal.id, note: 'Wir verkaufen nicht online' },
    ])
    assert.equal(analyses, 0, 'a refusal starts nothing')

    // A newer state saves nothing and never throws the typed text away unasked.
    await review({ proposal, refuse: 409 })
    await audience.fill('Pendler')
    await answer('Übernehmen').click()
    await says('Inzwischen gibt es einen neueren Stand. Es wurde nichts gespeichert.')
    assert.equal(await audience.inputValue(), 'Pendler')
    await screens('conflict')
    const newer = { ...first, questions: [{ field: 'audience', text: 'Wen berätst du?' }] }
    state.proposal = { ...proposal, id: randomUUID(), body: newer }
    state.refuse = 0
    await answer('Neuen Stand laden').click()
    await pane.getByPlaceholder('Wen berätst du?').waitFor()

    // A change shows the old text. The confirmed profile stays valid either way.
    const change = {
      ...proposal,
      changedSince: true,
      body: { statements: [first.statements[1]], questions: [] },
    }
    await review({ profile: { version: 3 }, proposal: change })
    await pane.getByText('Bisher: Fahrräder', { exact: true }).waitFor()
    await pane.getByText(/Prüfe die Angaben besonders genau/).waitFor()
    assert.equal(await audience.inputValue(), 'Pendler')
    await screens('change')
    await answer('Übernehmen').click()
    await says('accepted')
    assert.deepEqual(sent[0], {
      decision: 'accept',
      proposalId: proposal.id,
      documentId: profileId,
      version: 3,
      title: 'Unser Profil',
      profile: { ...saved, offer: 'Fahrräder und E-Bikes' },
      goal: null,
    })
    await review({ profile: { version: 3 }, proposal: change })
    await answer('Ablehnen').click()
    await pane.getByText(/Das bestätigte Profil bleibt gültig/).waitFor()
    await answer('Zurück').click()
    await pane.getByText('Bisher: Fahrräder', { exact: true }).waitFor()
    await answer('Ablehnen').click()
    await answer('Ablehnen').click()
    await says('rejected')
    assert.deepEqual(sent, [{ decision: 'reject', proposalId: proposal.id, note: null }])

    // Agents may wish for other words. A person sees what is new and what goes, and sends it all.
    const kept = { avoid: 'günstig', use: 'preiswert' }
    const wished = [kept, { avoid: 'Drahtesel', use: 'Fahrrad' }, { avoid: 'Testsieger', use: null }]
    const list = {
      ...proposal,
      body: {
        statements: [],
        questions: [],
        wordList: { words: wished, sources: first.statements[1]?.sources },
      },
    }
    const words = [kept, { avoid: 'Bike', use: 'Rad' }]
    const profile = () => sent[0]?.profile
    await review({ profile: { version: 3 }, words, proposal: list })
    await pane.getByText('Fällt weg', { exact: true }).waitFor()
    const news = pane.locator('.kx-wished')
    assert.deepEqual(await news.locator('del').allTextContents(), ['Drahtesel', 'Testsieger', 'Bike'])
    await pane.getByText('Ein Wort bleibt unverändert.', { exact: true }).waitFor()
    await screens('words')
    await answer('Übernehmen').click()
    await says('accepted')
    assert.deepEqual(profile(), { ...saved, words: wished })
    // Words that nobody asked about are left out. The server then keeps the ones it has.
    await review({ profile: { version: 3 }, words, proposal: change })
    await answer('Übernehmen').click()
    await says('accepted')
    assert.deepEqual(profile(), { ...saved, offer: 'Fahrräder und E-Bikes' })

    // Without the right to confirm the proposal can only be read.
    await review({ proposal, canManage: false })
    await says('Bestätigen kann, wer diese Website verwaltet.')
    assert.equal(await pane.getByRole('textbox').count(), 0)
    assert.equal(await answer('Übernehmen').count(), 0)
    await screens('read')
    await review({ proposal }, 'en', 'dark')
    await pane.getByLabel('Audience').waitFor()
    await screens('pane-english-dark')
  })
})
