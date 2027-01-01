import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { AxeBuilder } from '@axe-core/playwright'
import type { Locator } from 'playwright'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { ContentGate } from '@crawlfoundry/contracts/agent/content'
import { TaskDetail } from '@crawlfoundry/contracts/agents'
import { GithubSetup } from '@crawlfoundry/contracts/provider-settings'
import {
  GithubAccounts,
  RepositoryAction,
  RepositoryPublications,
  RepositoryResult,
  RepositoryView,
} from '@crawlfoundry/contracts/repository'
import { verifyLayout, windowEverywhere } from './checks.ts'
import { withComponent } from './component-page.ts'

const [workspaceId, organizationId, packageId, proposalId] = Array.from({ length: 4 }, () =>
  randomUUID(),
) as [string, string, string, string]
// The real dialogs, query hooks and HTTP client. Only the server is played.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider,useQueryClient} from '@tanstack/react-query'
  import {PageContext} from './context.ts'
  import {translator} from './messages.ts'
  import {workspaceApi} from './api.ts'
  import {ChangeDialog} from './repository-change.tsx'
  import {RepositoryCard,RepositoryConnect,RepositoryReturn} from './repository-connect.tsx'
  const site={workspaceId:'${workspaceId}',organizationId:'${organizationId}',domain:'alpenrad.example',accessRevision:'one',revision:1,modules:['agents','knowledge']}
  const snapshot={generation:1}
  function Page({locale,part,github}) {
    const cache=useQueryClient()
    const feed={getSnapshot:()=>snapshot,refresh:()=>void cache.invalidateQueries({queryKey:['feature']}),restart:()=>{window.restarted=true}}
    return <PageContext.Provider value={{data:{identity:{session:'test'},directory:{organizations:[{organizationId:'${organizationId}',accessRevision:'team'}]}},site,generation:1,locale,path:'/action',search:{github},
      openSite:(_,path,query)=>{window.opened=query},href:(path,query)=>'#'+path+'?'+new URLSearchParams(query),t:translator(locale),feed,client:workspaceApi('test',site)}}>
      <main id="main" className="stack"><h1>Action Center</h1>
        {part==='change'
          ?<ChangeDialog packageId='${packageId}' title='Seitentitel zu allgemein' close={()=>{window.closed=true}} improve={(draft)=>{window.improved=draft??true}}/>
          :<><div className="ac-center"><div className="ac-cards"><RepositoryCard/></div></div><section aria-label="Live"><RepositoryConnect/></section><RepositoryReturn/></>}
      </main>
    </PageContext.Provider>
  }
  let key=0
  const root=createRoot(document.getElementById('root'))
  window.addEventListener('show',({detail})=>{
    document.documentElement.dataset.theme=detail.theme
    document.documentElement.lang=detail.locale
    window.closed=window.improved=window.restarted=window.opened=undefined
    root.render(<QueryClientProvider client={new QueryClient()} key={++key}><Page {...detail}/></QueryClientProvider>)
  })
`
const pages = [
  ['/raeder/gravel', 'Gravelbikes | Alpenrad', 'Gravelbikes kaufen und testen | Alpenrad'],
  ['/raeder/touren', 'Touren | Alpenrad', 'Tourenräder für lange Strecken | Alpenrad'],
  ['/raeder/kinder', '', 'Kinderräder nach Größe finden | Alpenrad'],
].map(([path, before, after]) => ({ url: 'https://alpenrad.example' + path!, before, after }))
const task = TaskDetail.parse({
  workspaceId,
  packageId,
  revision: 2,
  requester: { kind: 'user', mine: true },
  worker: {
    agentId: randomUUID(),
    type: 'content_maker',
    name: null,
    provider: 'crawlfoundry',
    model: 'test/model',
    chosenBy: 'strategist',
  },
  briefVersion: 1,
  summary: null,
  steps: [],
  handedBack: 0,
  proposal: {
    proposalId,
    runId: randomUUID(),
    source: 'instruction',
    state: 'ready',
    briefVersion: 1,
    summary: 'Drei Titel konkreter',
    instruction: { steps: ['Titel ersetzen'], pages },
    createdAt: 1,
    approvedAt: null,
  },
  runs: [],
  wake: null,
  dismissal: null,
  lane: 'review',
})
const choice = {
  installationId: 1,
  repositoryId: 2,
  owner: 'alpenrad',
  repo: 'website',
  baseBranch: 'main',
}
const now = Date.now()
const token = 'a'.repeat(43)
const review = {
  token,
  content: {
    state: 'clear',
    reason: null,
    conflicts: [],
    unproven: [],
    checksum: 'a'.repeat(64),
  },
  expiresAt: now + 3_600_000,
  checks: true,
  preview: true,
  publishes: true as boolean | null,
  rest: [] as { path: string; before: string; after: string }[] | null,
}
const base = {
  workspaceId,
  packageId,
  proposalId,
  summary: 'Drei Titel konkreter',
  access: 'merge',
  files: 3,
  pullNumber: null as number | null,
  pullUrl: null as string | null,
  mergedAt: null as number | null,
  checkedAt: null as number | null,
}
const pull = { pullNumber: 7, pullUrl: 'https://github.com/alpenrad/website/pull/7' }
type Result = Record<string, unknown>
const ready = { ...base, state: 'open', stage: 'ready' }
const waiting = { ...base, ...pull, state: 'draft', stage: 'in_progress', reason: 'waiting' }
const merged = { ...base, ...pull, state: 'merged', stage: 'merged', mergedAt: now }
const live = { ...merged, state: 'verified', stage: 'live', checkedAt: now }

await test('a person connects a project, approves once and sees when the change is really live', async () => {
  const css = await build({
    entryPoints: [
      'packages/ui/src/theme.css',
      'apps/web/src/agents.css',
      'apps/web/src/repository.css',
      'apps/web/src/guide.css',
    ].map((path) => resolve(path)),
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    let stored: Result = ready
    let answers: Partial<Record<RepositoryAction['action'], Result | number>> = {}
    let view: Result = { forbidden: true }
    let shared: Result = {}
    let reachable = true
    let sent: Result[] = []
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      const body = request.method() === 'POST' ? (request.postDataJSON() as Result) : {}
      const refuse = (status: number) =>
        route.fulfill({
          status,
          json: {
            error: { 403: 'forbidden', 404: 'not_found', 409: 'conflict', 503: 'unavailable' }[status],
            requestId: randomUUID(),
          },
        })
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="de"><title>Action Center</title><meta name="viewport" content="width=device-width"><body><div id="root"></div>',
        })
      if (path.endsWith('/tasks/' + packageId + '/repository')) {
        const { action } = RepositoryAction.parse(body)
        sent.push(body)
        const answer = action === 'status' ? (answers.status ?? stored) : answers[action]
        if (typeof answer === 'number' || !answer) return refuse(answer ?? 409)
        if (action !== 'status') stored = answer
        return route.fulfill({ json: RepositoryResult.parse(answer) })
      }
      if (path.endsWith('/publications')) {
        const { stage, pullNumber, pullUrl, mergedAt, checkedAt } = ready
        const row = { packageId, proposalId, stage, pullNumber, pullUrl, mergedAt, checkedAt }
        const publications = [{ ...row, canApprove: true, waitsForPerson: true, spentCents: 12 }]
        return route.fulfill({ json: RepositoryPublications.parse({ workspaceId, publications }) })
      }
      if (path.endsWith('/tasks/' + packageId)) return route.fulfill({ json: task })
      if (path.endsWith('/organizations/' + organizationId + '/github'))
        return route.fulfill({
          json: GithubAccounts.parse({
            organizationId,
            service: 'ready',
            canSetUp: false,
            canManage: true,
            accounts: [],
            projects: [],
            links: [],
            ...shared,
          }),
        })
      if (path === '/api/v1/operator/github/setup')
        return route.fulfill({
          json: GithubSetup.parse({
            provider: 'github',
            steps: [
              {
                id: 'app',
                state: 'open',
                reason: view.service === 'off' ? 'unavailable' : null,
                checkedAt: null,
                copy: [],
              },
            ],
          }),
        })
      if (path.endsWith('/repository/check'))
        return route.fulfill({ json: { reachable, checkedAt: now } })
      if (path.endsWith('/repository')) {
        if (request.method() === 'POST') {
          sent.push(body)
          const { action, revision, ...rest } = body
          view = {
            ...view,
            revision: Number(revision) + 1,
            connection:
              action === 'choose'
                ? {
                    ...choice,
                    ...rest,
                    root: '',
                    organizationId,
                    workspaceId,
                    revision: Number(revision) + 1,
                  }
                : null,
          }
          return route.fulfill({
            json: { workspaceId, revision: view.revision, connection: view.connection },
          })
        }
        return view.forbidden ? refuse(403) : route.fulfill({ json: RepositoryView.parse(view) })
      }
      errors.push(path)
      await route.abort()
    })
    await page.goto('http://127.0.0.1/')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()

    const dialog = page.getByRole('dialog')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    const says = (text: string) => page.getByText(text, { exact: true }).first().waitFor()
    const count = (text: string) => page.getByText(text).count()
    const mark = (name: string) => page.evaluate((key) => Reflect.get(window, key) as unknown, name)
    const mounted = async (detail: Result) => {
      sent = []
      await page.evaluate((value) => dispatchEvent(new CustomEvent('show', { detail: value })), {
        locale: 'de',
        theme: 'light',
        ...detail,
      })
      await page.waitForLoadState('networkidle')
    }
    const change = (state: Result, next: typeof answers = {}, detail: Result = {}) => {
      stored = state
      answers = next
      return mounted({ part: 'change', ...detail })
    }
    const screens = async (name: string) => {
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, name + ' ' + width)
        await page.screenshot({
          path: '.agent-work/staging/browser/repository-' + name + '-' + width + '.png',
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
        name,
      )
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    const reviewed = (patch: Partial<NonNullable<RepositoryResult['review']>> = {}) => ({
      ...ready,
      state: 'review',
      review: { ...review, ...patch },
    })

    // One approval covers pull request and merge. Nobody sees files or branches.
    await change(ready, { review: reviewed(), approve: waiting })
    await says('Das geht live auf alpenrad.example')
    await says('Sonst ändert sich nichts.')
    await dialog.getByText('Bisher leer').waitFor()
    await dialog.getByText(/Content-Macher hat das für 0,12\s€ erarbeitet\./).waitFor()
    await screens('ready')
    await button('Freigeben und live stellen').click()
    await says('Freigegeben, GitHub prüft noch')
    assert.deepEqual(
      sent.map(({ action }) => action),
      ['status', 'review', 'approve'],
    )
    assert.equal(sent[2]?.token, token)
    assert.equal(await button('Freigeben und live stellen').count(), 0)
    await screens('waiting')

    const warning = reviewed({
      content: {
        ...review.content,
        state: 'review',
        reason: 'conflict',
        conflicts: [
          {
            page: 'https://alpenrad.example/team',
            paragraph: 1,
            quote: 'Wir sind 20 Personen.',
            kind: 'number',
            fact: {
              documentId: DocumentId.parse(randomUUID()),
              title: 'Teamgröße',
              quote: 'Wir sind 15 Personen.',
              updatedAt: now,
            },
          },
        ],
      },
    })
    await change(ready, { review: warning, approve: waiting })
    await dialog.getByText('/team', { exact: true }).waitFor()
    await says('Eine Stelle widerspricht deinem Wissen')
    const [conflict, below] = [0, 1].map((at) =>
      dialog.locator('.gh-stage > section:not([inert])').nth(at).locator('.gh-both > li'),
    ) as [Locator, Locator]
    assert.match(
      await conflict.innerText(),
      /Im Text\s+Wir sind 20 Personen\.\s+Im Wissen\s+Wir sind 15 Personen\.\s+Teamgröße/,
    )
    assert.match(
      (await conflict.getByRole('link', { name: 'Teamgröße' }).getAttribute('href')) ?? '',
      /wissen.*entry=/,
    )
    assert.equal(await button('Freigeben und live stellen').count(), 0)
    // The change stands below it in the same view, without a switch.
    await below.filter({ hasText: 'Gravelbikes kaufen und testen' }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: 'Ergebnis' }).count(), 0)
    await screens('conflict')
    await windowEverywhere(page, 'github-widerspruch')
    await button('Zurück an den Agenten').click()
    assert.match(
      String(await mark('improved')),
      /Unter \/team steht „Wir sind 20 Personen“\. Im Wissen „Teamgröße“ steht dagegen „Wir sind 15 Personen“\./,
    )
    await button('Trotzdem live stellen').click()
    await says('Freigegeben, GitHub prüft noch')
    assert.deepEqual(sent[2], { action: 'approve', token, confirmed: true, override: true })
    // The button names what really happens.
    for (const [publishes, label] of [
      [false, 'Trotzdem zusammenführen'],
      [null, 'Trotzdem Pull Request öffnen'],
    ] as const) {
      await change(ready, { review: { ...warning, review: { ...warning.review, publishes } } })
      await button(label).waitFor()
      assert.equal(
        await dialog.getByRole('button', { name: /live stellen|veröffentlichen/i }).count(),
        0,
      )
    }

    // Many findings never make the window scroll, and nothing hides behind them.
    const [one] = warning.review.content.conflicts
    const crowded: ContentGate = {
      ...review.content,
      ...{ state: 'review', reason: 'conflict' },
      conflicts: Array.from({ length: 12 }, (_, i) => ({
        ...one!,
        page: 'https://alpenrad.example/team/' + (i + 1),
        quote:
          `Wir sind ${20 + i} Personen. ` + 'Gemeinsam beraten wir dich in der Werkstatt. '.repeat(5),
      })),
      unproven: Array.from({ length: 9 }, (_, i) => ({
        ...{ page: 'https://alpenrad.example/raeder/' + (i + 1), paragraph: 1 },
        quote: `Seit ${1990 + i} bauen wir Räder für lange Strecken und kurze Wege in der Stadt.`,
      })),
    }
    const rest = Array.from({ length: 5 }, (_, i) => ({
      ...{ path: `src/seite-${i}.html`, before: '12 Monate', after: '24 Monate' },
    }))
    await change(ready, { review: reviewed({ content: crowded, rest }) })
    await says('12 Stellen widersprechen deinem Wissen')
    assert.ok((await conflict.count()) <= 3)
    await dialog.getByText('Außerdem wurde noch etwas geändert').first().waitFor()
    await windowEverywhere(page, 'github-viele')
    await button('Ansehen').click()
    await windowEverywhere(page, 'github-viele-aenderung')
    await dialog.getByRole('button', { name: 'Hinweise 9' }).click()
    await says('Nur ein Hinweis: 9 Stellen nennen Zahlen ohne Quelle.')
    await dialog.getByText(/Seit 1990 bauen wir Räder/).waitFor()
    await windowEverywhere(page, 'github-viele-hinweise')

    // Not checked is something else than nothing found, each with its own sentence.
    const clear = 'Kein Widerspruch zum bestätigten Wissen.'
    for (const [reason, text] of [
      ['no_facts', 'Nicht verglichen. Für diese Website ist noch kein Wissen bestätigt.'],
      ['disabled', 'Nicht verglichen. Wissen ist für diese Website ausgeschaltet.'],
      ['no_right', 'Nicht verglichen. Du hast keinen Zugriff auf das Wissen dieser Website.'],
      ['no_text', 'Nichts zu vergleichen. Das Ergebnis enthält keinen neuen Text.'],
      ['partial', 'Nur teilweise verglichen. Es gibt mehr Wissen, als auf einmal geprüft wird.'],
    ] as const) {
      await change(ready, {
        review: reviewed({ content: { ...review.content, state: 'unchecked', reason } }),
      })
      await says(text)
      assert.equal(await count(clear), 0)
      assert.equal(await button('Freigeben und live stellen').isEnabled(), true)
    }
    await change(ready, { review: reviewed() })
    await says(clear)

    // The text or the knowledge moved on, or the check ran out. Neither starts an agent.
    await change(ready, { review: reviewed(), approve: 409 })
    await button('Freigeben und live stellen').click()
    await says('Text oder Wissen hat sich seit der Prüfung geändert')
    assert.equal(await dialog.getByRole('button', { name: /freigeben/i }).count(), 0)
    await windowEverywhere(page, 'github-geaendert')
    await button('Erneut prüfen').click()
    await button('Freigeben und live stellen').waitFor()
    await change(
      { ...base, ...pull, state: 'stale', stage: 'stopped', reason: 'content' },
      { review: reviewed() },
    )
    await says('Text oder Wissen hat sich seit der Prüfung geändert')
    await button('Erneut prüfen').click()
    await button('Freigeben und live stellen').waitFor()
    await change(ready, { review: reviewed({ expiresAt: Date.now() + 2500 }) })
    await says('Die Prüfung ist abgelaufen')
    answers.review = reviewed()
    await button('Erneut prüfen').click()
    await button('Freigeben und live stellen').waitFor()
    assert.ok(sent.every(({ action }) => action === 'status' || action === 'review'))

    // Everything the agent did not mention stands in front of the approval.
    await change(ready, {
      review: reviewed({
        rest: [{ path: 'src/agb.html', before: '12 Monate', after: '24 Monate' }],
      }),
    })
    await says('Außerdem wurde noch etwas geändert')
    await dialog.getByText('24 Monate').waitFor()
    await screens('more')
    await button('Nachbessern lassen').click()
    assert.equal(await mark('improved'), true)
    await change(ready, { review: reviewed({ rest: null }) })
    await says('Ob sich noch etwas ändert, ist nicht feststellbar')
    assert.equal(await count('Sonst ändert sich nichts.'), 0)

    // A host that may not publish by itself is named before the approval.
    await change(ready, { review: reviewed({ publishes: false }) })
    await says('Dein Hoster veröffentlicht vielleicht nicht von selbst')
    await button('Freigeben und zusammenführen').waitFor()
    assert.equal(await count('live stellen'), 0)
    assert.equal(await count('Das geht live'), 0)
    await screens('manual-host')
    await change(ready, { review: { ...reviewed({ publishes: null }), access: 'pull_request' } })
    await button('Freigeben und Pull Request öffnen').waitFor()

    // Merged is not live.
    await change(merged, { reconcile: merged })
    await says('Zusammengeführt, noch nicht bestätigt')
    assert.equal(await count('Das ist jetzt live'), 0)
    await screens('merged')
    const missing = { ...merged, stage: 'not_live', mergedAt: now - 3_600_000 }
    for (const [reason, text] of [
      ['deployment', 'Dein Hoster hat noch keine Veröffentlichung gemeldet.'],
      ['cache', 'aus einem Zwischenspeicher.'],
      ['recheck', 'die Seiten zeigen die Änderung aber noch nicht.'],
    ] as const) {
      await change({ ...missing, reason }, { reconcile: { ...missing, reason } })
      await says('Zusammengeführt, noch nicht live')
      assert.equal(await count(text), 1)
      assert.equal(await count('Das ist jetzt live'), 0)
    }
    await screens('not-live')
    answers.reconcile = live
    await button('Erneut prüfen').click()
    await says('Das ist jetzt live')
    await screens('live')

    // Someone else approved it: the stored state is shown instead of an error.
    await change(waiting)
    await says('Freigegeben, GitHub prüft noch')
    assert.deepEqual(
      sent.map(({ action }) => action),
      ['status', 'reconcile'],
    )

    // Ended approvals name the cause and the one step that helps.
    const stopped = (reason: string) => ({ ...base, ...pull, state: 'stale', stage: 'stopped', reason })
    for (const [reason, title, hint] of [
      [
        'merge_unreadable',
        'Projektregeln nicht lesbar',
        'Bitte die Projektleitung, den Lesezugriff auf GitHub zu prüfen. Starte dann die Freigabe erneut.',
      ],
      [
        'merge_restricted',
        'GitHub lässt die Übernahme so nicht zu',
        'Prüfe auf GitHub, welche Übernahme erlaubt ist und welche Freigaben fehlen. Starte dann die Freigabe erneut.',
      ],
    ] as const) {
      for (const theme of ['dark', 'light']) {
        await change(ready, { review: stopped(reason) }, { theme })
        await says(title)
        await says(hint)
        assert.equal(await button('Freigeben und live stellen').count(), 0)
        await button('Erneut zur Freigabe').waitFor()
        await screens(theme === 'light' ? reason : reason + '-dark')
      }
      answers.review = reviewed()
      await button('Erneut zur Freigabe').click()
      await button('Freigeben und live stellen').waitFor()
    }
    await change(stopped('closed'))
    await says('Der Pull Request wurde auf GitHub geschlossen')
    assert.equal(await button('Erneut zur Freigabe').count(), 0)
    await screens('closed')
    await button('Neu erarbeiten lassen').click()
    assert.equal(await mark('improved'), true)
    await change(stopped('checks'), { review: reviewed() })
    await says('Eine Prüfung ist fehlgeschlagen')
    await button('Erneut zur Freigabe').click()
    await button('Freigeben und live stellen').waitFor()

    // GitHub is silent, the task moved on or somebody may only look.
    await change(ready, { review: 503 })
    await says('GitHub antwortet nicht')
    answers.review = reviewed()
    await button('Erneut prüfen').click()
    await button('Freigeben und live stellen').waitFor()
    await change(ready, { review: 409 })
    await says('Dieser Vorschlag gilt nicht mehr')
    await change(ready, { status: 403 })
    await says('Freigeben kann das eine Person, die diese Website verwaltet.')
    assert.equal(await dialog.getByRole('button', { name: /Freigeben|prüfen/ }).count(), 0)
    assert.equal(await mark('restarted'), undefined)

    // After a restore the refusal names the connection instead of the rights of the person.
    const kept = { ...choice, root: '', access: 'merge', organizationId, workspaceId, revision: 4 }
    const gone = { workspaceId, revision: 4, connection: kept, canSetUp: false, lost: true }
    view = { ...gone, service: 'ready' }
    await change(ready, { review: 403 })
    await says('Bitte neu verbinden')
    assert.equal(await count('Freigeben kann das eine Person'), 0)
    assert.equal(await button('Erneut prüfen').count(), 0)
    await screens('change-lost')
    await button('Neu verbinden').click()
    await page.waitForFunction(() => 'opened' in window && !!window.opened)
    // Somebody who cannot set it up sees who has to act and no button.
    view = { ...gone, service: 'setup' }
    await change(ready, { review: 403 })
    await says('GitHub muss neu eingerichtet werden')
    assert.equal(await dialog.getByRole('button', { name: /verbinden|einrichten|prüfen/ }).count(), 0)
    view = { forbidden: true }

    await change(ready, { review: reviewed() }, { locale: 'en', theme: 'dark' })
    await button('Approve and go live').waitFor()
    await screens('ready-dark')

    // Connecting: no typing of names, rights or branches.
    const settings = { workspaceId, revision: 0, connection: null, service: 'ready', canSetUp: false }
    const open = () => page.getByRole('main').getByRole('button').first().click()
    view = settings
    await mounted({})
    await says('Nur Anleitungen')
    await open()
    await says('Änderungen direkt umsetzen')
    await button('Mit GitHub verbinden').waitFor()
    await screens('connect')
    const project = { installationId: 1, repositoryId: 2, owner: 'alpenrad', repo: 'website' }
    const account = { installationId: 1, account: 'alpenrad', state: 'ready', sites: [] }
    shared = { accounts: [account], projects: [project, { ...project, repositoryId: 3, repo: 'shop' }] }
    await mounted({ github: 'choose' })
    await says('Welches Projekt gehört zu alpenrad.example?')
    assert.equal(await button('Verbinden').isDisabled(), true)
    // Going live is never the default.
    assert.equal(await dialog.getByRole('radio', { name: /Nur vorschlagen/ }).isChecked(), true)
    await screens('pick')
    await dialog.getByRole('radio', { name: /website/ }).check()
    await button('Verbinden').click()
    // The result stays visible until the person closes it.
    await says('GitHub für alpenrad.example')
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()
    await page.waitForFunction(() => 'opened' in window && !!window.opened)
    assert.deepEqual(sent, [
      { action: 'choose', installationId: 1, repositoryId: 2, access: 'pull_request', revision: 0 },
    ])
    shared = { accounts: [{ ...account, state: 'all' }] }
    view = settings
    // Shared as a whole, but nothing is listed yet: one sentence and one button.
    await mounted({})
    await open()
    await button('Projekte laden').waitFor()
    await says('Melde dich bei GitHub an, dann erscheinen hier alle Projekte, die du dort verwaltest.')
    assert.equal(await dialog.getByRole('radio').count(), 0)
    assert.equal(await dialog.getByRole('searchbox').count(), 0)
    assert.equal(await button('Projekt fehlt').count(), 0)
    await screens('pick-load')
    // Right after a sign-in that brought nothing, the same button would only repeat it.
    await mounted({ github: 'choose' })
    await dialog.getByText(/^GitHub hat kein passendes Projekt bestätigt/).waitFor()
    await button('Konto hinzufügen').waitFor()
    assert.equal(await button('Projekte laden').count(), 0)
    assert.equal(await button('Verbinden').isDisabled(), true)
    // Projects with the same name: the account named like the website decides.
    shared = {
      accounts: [
        { ...account, state: 'all' },
        { ...account, installationId: 6, account: 'agentur' },
      ],
      projects: [{ ...project, installationId: 6, repositoryId: 7, owner: 'agentur' }, project],
    }
    await mounted({ github: 'choose' })
    await dialog.getByRole('group', { name: 'alpenrad' }).getByRole('radio', { checked: true }).waitFor()
    shared = {
      accounts: [{ ...account, state: 'all' }],
      projects: [
        { ...project, repositoryId: 3, repo: 'alpha', updatedAt: 10 },
        { ...project, repositoryId: 4, repo: 'zulu', updatedAt: 20 },
        { ...project, homepageHost: 'www.alpenrad.example' },
      ],
    }
    await mounted({ github: 'choose' })
    const list = dialog.locator('.gk-list')
    await list.getByRole('radio', { name: 'website' }).waitFor()
    assert.deepEqual(await list.locator('label').allTextContents(), ['website', 'zulu', 'alpha'])
    assert.equal(await list.getByRole('radio', { name: 'website' }).isChecked(), true)
    await dialog.getByRole('searchbox').fill('zulu')
    assert.equal(await list.getByRole('radio').count(), 1)
    await list.getByRole('radio', { name: 'zulu' }).check()
    await button('Verbinden').click()
    await says('GitHub für alpenrad.example')
    assert.deepEqual(sent, [
      { action: 'choose', installationId: 1, repositoryId: 4, access: 'pull_request', revision: 0 },
    ])
    view = settings
    shared = {}
    await mounted({ github: 'taken' })
    await says('Dieses GitHub-Konto ist schon mit einer anderen Organisation verbunden')

    // The empty column of the plan offers the same start.
    view = settings
    await mounted({})
    await page.getByRole('region', { name: 'Live' }).getByRole('button').click()
    await says('Änderungen direkt umsetzen')

    // Checking and disconnecting.
    view = {
      ...settings,
      revision: 4,
      connection: {
        ...choice,
        root: '',
        access: 'merge',
        organizationId,
        workspaceId,
        revision: 4,
      },
    }
    await mounted({})
    await says('website')
    await open()
    await button('Zugriff prüfen').click()
    await dialog.getByText(/^Geprüft: /).waitFor()
    await screens('connected')
    reachable = false
    await button('Zugriff prüfen').click()
    await says('GitHub antwortet nicht')
    await button('Trennen').click()
    await says('alpenrad.example von GitHub trennen?')
    await screens('disconnect')
    await button('Trennen').click()
    await says('Nur Anleitungen')
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(sent, [{ action: 'disconnect', revision: 4 }])

    // A colleague confirmed this project. Whoever manages the website still changes
    // what happens after an approval, and no other project is chosen in its place.
    shared = { accounts: [account], projects: [{ ...project, repositoryId: 3, repo: 'shop' }] }
    view = {
      ...settings,
      revision: 4,
      connection: {
        ...choice,
        root: '',
        access: 'pull_request',
        organizationId,
        workspaceId,
        revision: 4,
      },
    }
    await mounted({ github: 'choose' })
    assert.equal(await dialog.getByRole('radio', { name: /website/ }).isChecked(), true)
    assert.equal(await button('Speichern').isDisabled(), true)
    await dialog.getByRole('radio', { name: /Direkt live stellen/ }).check()
    await button('Speichern').click()
    await says('GitHub für alpenrad.example')
    assert.deepEqual(sent, [
      { action: 'choose', installationId: 1, repositoryId: 2, access: 'merge', revision: 4 },
    ])
    // Renamed at GitHub: still the chosen project, listed first, and saving takes the name over.
    shared = {
      accounts: [{ ...account, state: 'all' }],
      projects: [
        { ...project, repositoryId: 3, repo: 'shop', updatedAt: 20 },
        { ...project, repo: 'neuer-name', updatedAt: 10 },
      ],
    }
    await mounted({ github: 'choose' })
    await dialog.getByRole('radio', { name: 'neuer-name' }).waitFor()
    assert.deepEqual(await dialog.locator('.gk-list label').allTextContents(), ['neuer-name', 'shop'])
    assert.equal(await dialog.getByRole('radio', { name: 'neuer-name' }).isChecked(), true)
    assert.equal(await button('Speichern').isDisabled(), false)
    // The account is no longer usable. The person decides which project follows.
    shared = {
      accounts: [{ ...account, installationId: 5 }],
      projects: [{ ...project, installationId: 5, repositoryId: 3, repo: 'website' }],
    }
    await mounted({ github: 'choose' })
    assert.equal(await dialog.getByRole('radio', { name: /website/ }).isChecked(), false)
    assert.equal(await button('Speichern').isDisabled(), true)
    shared = {}

    // The operator sets GitHub up once. Everybody else learns who has to act.
    view = { ...settings, service: 'setup', canSetUp: true }
    await mounted({})
    await open()
    await says('App bei GitHub anlegen')
    await dialog.getByRole('radio', { name: 'In einer Organisation' }).check()
    assert.equal(await button('Bei GitHub anlegen').count(), 0)
    await dialog.locator('input[name="guide-account"]').fill('alpenrad')
    await button('Bei GitHub anlegen').waitFor()
    await screens('setup')
    // The service does not run yet. Only the operator sees the command for the server.
    view = { ...settings, service: 'off', canSetUp: true }
    await mounted({})
    await open()
    await says('GitHub auf dem Server einschalten')
    await dialog.getByText('cf.mjs github').waitFor()
    await screens('off')
    view = { ...settings, service: 'setup' }
    await mounted({})
    await open()
    await says('GitHub ist noch nicht eingerichtet')
    view = { ...settings, service: 'off' }
    await mounted({})
    await open()
    await says('GitHub ist auf dem Server ausgeschaltet')
    assert.equal(await dialog.getByText('cf.mjs github').count(), 0)
    // A connection whose keys are missing or whose service is off stays visible and
    // says who does what next.
    const connection = {
      ...choice,
      root: '',
      access: 'merge',
      organizationId,
      workspaceId,
      revision: 4,
    }
    view = { ...settings, revision: 4, connection, lost: true }
    await mounted({})
    await says('Bitte neu verbinden')
    await open()
    await dialog.getByText(/^Die Schlüssel für diese Verbindung fehlen/).waitFor()
    assert.equal(await button('Zugriff prüfen').count(), 0)
    await screens('lost')
    await button('Neu verbinden').click()
    await says('Änderungen direkt umsetzen')
    view = { ...settings, service: 'setup', canSetUp: true, revision: 4, connection, lost: true }
    await mounted({})
    await open()
    await says('GitHub muss neu eingerichtet werden')
    // The operator is addressed directly. Nothing claims an access that is gone.
    await dialog.getByText(/Richte GitHub zuerst neu ein/).waitFor()
    assert.equal(await dialog.getByText('Dateien dieser Website lesen').count(), 0)
    assert.equal(await dialog.getByText('GitHub muss neu eingerichtet werden').count(), 1)
    await screens('lost-setup')
    await button('Neu einrichten').click()
    await says('App bei GitHub anlegen')
    view = { ...settings, service: 'off', revision: 4, connection }
    await mounted({})
    await open()
    await says('GitHub ist auf dem Server ausgeschaltet')
    assert.equal(await button('Einschalten').count(), 0)
    view = { ...settings, service: 'off', canSetUp: true, revision: 4, connection }
    await mounted({})
    await open()
    await button('Einschalten').click()
    await dialog.getByText('cf.mjs github').waitFor()
    assert.deepEqual(sent, [])
    view = { forbidden: true }
    await mounted({})
    await page.getByText('Website-Änderungen').waitFor({ state: 'detached' })
    assert.equal(await mark('restarted'), undefined)
  })
})
