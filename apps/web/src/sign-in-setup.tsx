import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  ProviderResult,
  ProviderSettingsInput,
  SignInPreviewResult,
  type GoogleReason,
  type ProviderSettings,
  type ProviderSetup,
  type SignInImpact,
  type SignInProvider,
} from '@crawlfoundry/contracts/provider-settings'
import type { GuideState } from '@crawlfoundry/ui'
import { errorLabel, read, workspaceApi } from './api.ts'
import { closeVisit, startProbe, useConnectVisit } from './connect-visit.ts'
import { useSessionPage } from './context.ts'
import type { GuideAnswer } from './guide-fields.tsx'
import { freeName } from './google-match.ts'
import { signInLabels } from './google-messages.ts'
import { Give, goTo, press, say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { Refusal } from './payment-board.ts'
import { googlePage, providerLinks } from './provider-links.ts'
import type { Steps } from './provider-setup.tsx'
import { issues, providersApi, type useProviderSettings } from './provider-store.ts'

export const signInNames = { google: 'Google', bing: 'Bing' } as const satisfies Record<
  SignInProvider,
  string
>
// What Google itself has to allow before it answers.
const disabled = {
  search_console: 'gxNoSearch',
  analytics_admin: 'gxNoAdmin',
  analytics_data: 'gxNoData',
} as const satisfies Record<string, Label>

// The access with which every website of the installation signs in to Google or Bing, as far as
// the server has confirmed it.
export function useSignInSetup(
  kind: SignInProvider,
  store: ReturnType<typeof useProviderSettings>,
  settings: ProviderSettings,
  steps: Steps,
  setup: ProviderSetup,
) {
  const { t, locale, data, path, search, go } = useSessionPage()
  const cache = useQueryClient()
  const headers = { ...store.headers, 'X-Crawl-Provider': kind }
  const name = signInNames[kind]
  const item = settings.items.find((entry) => entry.kind === kind)
  const stepOf = (id: string) => setup.steps.find((step) => step.id === id)
  const callback =
    setup.steps.flatMap(({ copy }) => copy).find(({ id }) => id === 'callback')?.value ?? ''
  const clientId = typeof item?.settings.clientId === 'string' ? item.settings.clientId : undefined
  const testing = item?.settings.testing === true

  async function refresh() {
    const fresh = await steps.load().catch(() => undefined)
    if (fresh) steps.put(fresh)
    cache.invalidateQueries({ queryKey: ['operator-provider-setups'] }).catch(() => undefined)
    return fresh
  }
  const bad = (what: ReactNode, fix?: ReactNode, more: Partial<GuideAnswer> = {}): GuideAnswer => ({
    state: 'bad',
    again: 'check',
    ...more,
    say: (
      <>
        <strong>{what}</strong> {fix}
      </>
    ),
  })
  // A sign-in that failed, with the page that settles it.
  const trouble = (reason: GoogleReason): GuideAnswer => {
    if (reason === 'redirect_mismatch' || reason === 'no_return')
      return bad(
        t('gxNoReturn', { name }),
        say(t('gxNoReturnFix'), {
          copy: <Give value={callback} words={t('gxCopyAddress')} />,
          page: goTo(kind === 'google' ? providerLinks.google.client : providerLinks.bing.client),
        }),
        { reason },
      )
    const page = kind === 'google' ? googlePage(reason) : undefined
    return bad(
      t(signInLabels[reason]),
      page && say(t('gxOpenPage'), { page: goTo(providerLinks.google[page]) }),
      { reason },
    )
  }

  // Whoever signed in with the former client has to do it again, so nobody changes it unasked.
  const agreed = useRef(false)
  async function save(
    values: { clientId: string; secret?: string; testing?: boolean },
    retry: () => void,
  ): Promise<GuideAnswer> {
    const { clientId: id, secret } = values
    const input = ProviderSettingsInput.safeParse({
      kind,
      version: item?.version ?? 0,
      settings: { clientId: id, ...(kind === 'google' && { testing: values.testing ?? testing }) },
      ...(secret && { secret }),
    })
    if (!input.success) {
      const at = input.error.issues[0]?.path.at(-1)
      return at === 'clientId'
        ? bad(t(kind === 'google' ? 'gxIdShort' : 'gxIdWrong'), t('gxCopyAgain'), {
            at: 'id',
            again: 'paste',
          })
        : bad(t('gvIncomplete'), undefined, { again: 'paste' })
    }
    const request = providersApi.preview.$post({ json: { kind, clientId: id } }, { headers })
    const { impact } = await read(request, SignInPreviewResult)
    if (impact.accounts && !agreed.current)
      return bad(
        t('gxImpact', { count: impact.accounts }),
        say(t('gxImpactGo'), {
          go: press(() => {
            agreed.current = true
            retry()
          }),
        }),
      )
    agreed.current = false
    const json = { ...input.data, impact }
    const result = await read(providersApi.$post({ json }, { headers }), ProviderResult)
    if (!result.ok) {
      if (result.issue === 'conflict') await store.reload()
      return result.issue === 'invalid_client'
        ? bad(t('gxPairWrong', { name }), t('gxCopyAgain'), { again: 'paste' })
        : bad(t(issues[result.issue]))
    }
    await refresh()
    store.stored(result.settings)
    return { state: 'ok', say: t('gxStored') }
  }
  async function impactOf(): Promise<SignInImpact> {
    const request = providersApi.preview.$post({ json: { kind, clientId: null } }, { headers })
    return (await read(request, SignInPreviewResult)).impact
  }
  async function remove(impact: SignInImpact) {
    if (!item) return
    const json = { kind, version: item.version, confirmed: true as const, impact }
    const result = await read(providersApi.remove.$post({ json }, { headers }), ProviderResult)
    if (!result.ok) throw new Refusal(issues[result.issue])
    store.stored(result.settings)
  }

  // The trial runs on a website of the operator, because every sign-in belongs to one.
  const visit = useConnectVisit()
  const own = visit?.probe && visit.service === kind ? visit : undefined
  const site = data.sites.find(
    ({ canManage, modules, archived }) => canManage && !archived && modules?.includes('googleSearch'),
  )
  const [leaving, leave] = useState(false)
  const [failed, fail] = useState<GuideAnswer>()
  function signIn() {
    if (!site) return
    leave(true)
    fail(undefined)
    const client = workspaceApi(data.identity.session, site)
    const start = async () => {
      if (kind === 'bing') return client.beginBing({ shared: false })
      const { accounts } = await client.googleAccounts('gsc', new AbortController().signal)
      const account = {
        label: freeName(t('gcOwnName', { name: data.identity.name }), accounts),
        shared: false,
      }
      return client.googleBegin(
        site.modules?.includes('monitoring')
          ? { ...account, providers: ['gsc', 'ga4'] }
          : { ...account, provider: 'gsc' },
      )
    }
    start()
      .then(({ url }) => {
        const { subject: person } = data.identity
        startProbe(kind, { person, site: site.workspaceId, path, search })
        window.location.assign(url)
      })
      .catch((error: unknown) => {
        leave(false)
        fail(bad(t(errorLabel(error))))
      })
  }
  // Back from Google its services are read once. Only that shows whether one of them is still off.
  const [reading, setReading] = useState(false)
  const asked = useRef<unknown>(undefined)
  const answer = own?.answer
  useEffect(() => {
    if (!answer || asked.current === answer) return
    asked.current = answer
    const signedIn = answer.google !== 'failed' && answer.google !== 'cancelled'
    const client = site && workspaceApi(data.identity.session, site)
    setReading(true)
    const look =
      kind === 'google' && signedIn && client
        ? client.googleChoices({ fresh: true }, new AbortController().signal)
        : null
    Promise.resolve(look)
      .catch(() => undefined)
      .then(refresh)
      .catch(() => undefined)
      .finally(() => setReading(false))
  })
  const off = (Object.keys(disabled) as (keyof typeof disabled)[]).find((id) =>
    stepOf(id)?.reason?.endsWith('_disabled'),
  )
  const login = stepOf('login')
  const attempt = stepOf('attempt')
  const cancelled = answer?.google === 'cancelled' || answer?.bing === 'cancelled'
  const said = (): GuideAnswer | undefined => {
    if (failed) return failed
    if (cancelled) return bad(t('oauthCancelled'))
    if (answer?.google === 'failed' || answer?.bing === 'failed')
      return trouble(answer.reason ?? 'unavailable')
    if (off) {
      const reason = stepOf(off)?.reason as GoogleReason
      const page = googlePage(reason)
      return bad(
        t(disabled[off]),
        page && say(t('gxEnableFix'), { page: goTo(providerLinks.google[page]) }),
        { reason },
      )
    }
    if (answer?.google === 'partial')
      return {
        state: 'late',
        say: t('gxPartial', { service: t(answer.missing === 'gsc' ? 'gxSearch' : 'gxAnalytics') }),
      }
    if (login?.state === 'done')
      return {
        state: 'ok',
        say: t(answer?.bing === 'connected' ? 'gxProbeLinked' : 'gxProbeOk', {
          name,
          domain: site?.domain ?? '',
        }),
      }
    if (attempt?.reason) return trouble(attempt.reason as GoogleReason)
    return undefined
  }
  const result = said()
  const state: GuideState = leaving || reading ? 'busy' : (result?.state ?? 'open')

  return {
    t,
    locale,
    go,
    kind,
    name,
    item,
    // Read from the file of an earlier setup, until an access is stored here.
    filed: !item && settings.fallback.includes(kind),
    stored: stepOf('client')?.state === 'done',
    stepOf,
    callback,
    clientId,
    testing,
    trouble,
    save,
    impactOf,
    remove,
    probe: { site, signIn, state, answer: result, proven: login?.state === 'done' && !off },
    returned: !!answer,
    // The answer belongs to this window and leaves with it.
    left: () => {
      if (own) closeVisit()
    },
  }
}
export type SignInAccess = ReturnType<typeof useSignInSetup>
