import { useRef, useState } from 'react'
import {
  Login,
  sameWebsite,
  type Connection,
  type Destination,
  type SourceFailure,
  type SourceState,
} from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import type { GuideAnswer } from './guide-fields.tsx'
import { say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { readDaily, unread, wrong } from './site-parts.tsx'

// The services that count visitors and hand out a key, a token or a login.
export type SourceKind = 'umami' | 'plausible' | 'matomo' | 'cloudflare'
export const isSourceKind = (word: string): word is SourceKind => word in sourceNames
export const sourceNames = {
  umami: 'Umami',
  plausible: 'Plausible',
  matomo: 'Matomo',
  cloudflare: 'Cloudflare',
} as const satisfies Record<SourceKind, string>
// Where the service runs. linked: beside this installation, which knows its own way in.
export type Home = 'cloud' | 'server' | 'linked'

// "analytics.example.com" is what people paste. Only https reaches a service.
export function fullAddress(typed: string) {
  const text = typed.trim().replace(/\/+$/, '')
  const address = /^[a-z]+:\/\//i.test(text) || !text ? text : 'https://' + text
  return Login.safeParse({ provider: 'matomo', address, token: 'x' }).success ? address : undefined
}
function loginOf(
  kind: SourceKind,
  home: Home,
  { address, key, account, user, password }: Record<string, string | undefined>,
) {
  const own = home === 'server' && address ? { address } : {}
  if (kind !== 'umami')
    return Login.safeParse({ provider: kind, token: key, ...own, ...(account && { account }) })
  const auth =
    home === 'server' ? { kind: home, address, username: user, password } : { kind: 'cloud', token: key }
  return Login.safeParse({ provider: kind, auth })
}

// Why no numbers arrive from a connected service, in one sentence.
const broken = {
  access: 'gsNoAccess',
  unavailable: 'gsNoAnswer',
  mismatch: 'gsGone',
  quota: 'gsQuota',
  setup: 'gsServicesOff',
  invalid: 'gsUnreadable',
  empty: 'gsUnreadable',
} as const satisfies Record<SourceFailure, Label>
export const sourceTrouble = (source: Connection): Label | undefined =>
  source.restored
    ? 'gsRestored'
    : // Nothing to read yet is no trouble with the connection.
      source.failure && source.failure !== 'empty'
      ? broken[source.failure]
      : undefined
// Asking again cannot help here, only a new access can.
export const needsAccess = (source: Connection) =>
  source.restored || source.failure === 'access' || source.failure === 'mismatch'

// Connecting one of these services, or giving a connected one a new access. The server signs in,
// looks for the website and reads its numbers once before anything counts as connected.
export function useSourceLink(kind: SourceKind, state: SourceState, put: (next: SourceState) => void) {
  const { t, client, site } = usePage()
  const name = sourceNames[kind]
  const { source } = state
  const words = { name, domain: site.domain }
  // Several entries for the same website: somebody has to say which one counts.
  const [choices, offer] = useState<Destination[]>([])
  const [target, aim] = useState('')
  const [joined, join] = useState(false)
  // The login waits in memory for the choice of the website, never longer.
  const waiting = useRef<Login>(undefined)
  // The same choice keeps its request, so repeating a lost answer connects nothing twice.
  const request = useRef({ id: '', about: '' })

  function refusal(issue: SourceFailure, home: Home): GuideAnswer {
    const own = home === 'server'
    switch (issue) {
      case 'access':
        if (kind === 'umami' && own)
          return wrong(t('gsLoginWrong'), t('gsLoginFix', words), { again: 'paste', reason: issue })
        return wrong(t('gsKeyWrong', words), say(t(keyFix[kind], words)), {
          again: 'paste',
          reason: issue,
        })
      case 'unavailable':
        return own || kind === 'matomo'
          ? wrong(t('gsAddressSilent', words), t('gsAddressFix'), { reason: issue })
          : wrong(t('gsSilent', words), t('gsSoon'), { reason: issue })
      case 'mismatch':
        return missing(issue)
      case 'invalid':
      case 'empty':
        return own || kind === 'matomo'
          ? wrong(t('gsOtherThere', words), t('gsAddressFix'), { reason: issue })
          : wrong(t('gsUnreadable', words), t('gsSoon'), { reason: issue })
      case 'quota':
      case 'setup':
        return wrong(t(broken[issue], words), undefined, { reason: issue })
    }
  }
  const missing = (reason?: string) => wrong(t('gsMissing', words), t('gsMissingFix', words), { reason })

  async function connect(login: Login, to: string, home: Home): Promise<GuideAnswer> {
    const about = JSON.stringify([login, to])
    if (request.current.about !== about) request.current = { id: crypto.randomUUID(), about }
    const replace = source?.provider === kind ? { replace: source.id } : {}
    const result = await client.sourceConnect({
      request: request.current.id,
      input: { login, target: to, ...replace },
    })
    if (!result.ok) return refusal(result.issue, home)
    waiting.current = undefined
    request.current = { id: '', about: '' }
    const next = result.state.source
    await readDaily(client, 'monitoring', next)
    put(result.state)
    offer([])
    join(true)
    const trouble = next && sourceTrouble(next)
    return trouble
      ? { state: 'late', say: t(trouble, words), reason: next.failure }
      : { state: 'ok', say: t('gsArrives', words) }
  }
  return {
    kind,
    name,
    words,
    source,
    choices,
    target,
    aim,
    joined,
    async check(home: Home, values: Record<string, string>): Promise<GuideAnswer> {
      join(false)
      offer([])
      const parsed = loginOf(kind, home, values)
      if (!parsed.success) return wrong(t('gsKeyOdd'), t('gsCopyAgain'), { again: 'paste' })
      const found = await client.sourceSites(parsed.data)
      if (!found.ok) return refusal(found.issue, home)
      const fits = found.items.filter((item) => sameWebsite(item.domain, site.domain))
      // The numbers so far belong to this entry, so it stays the first choice.
      const same = fits.find((item) => item.id === source?.target)
      const only = same ?? (fits.length === 1 ? fits[0] : undefined)
      if (only) return connect(parsed.data, only.id, home)
      const [first] = fits
      if (!first) return missing()
      waiting.current = parsed.data
      offer(fits)
      aim(first.id)
      return { state: 'ok', say: t('gsSeveral', { ...words, count: fits.length }) }
    },
    // The one that was chosen among several.
    choose: (home: Home) =>
      waiting.current
        ? connect(waiting.current, target, home)
        : Promise.resolve(wrong(t('gsKeyOdd'), t('gsCopyAgain'))),
    linked: (to: string) => connect({ provider: 'umami', auth: { kind: 'linked' } }, to, 'linked'),
    // Reads the connected service once more.
    async again(): Promise<GuideAnswer | undefined> {
      if (!source) return undefined
      const next = await client.sourceRefresh({
        feature: 'monitoring',
        id: source.id,
        automatic: false,
      })
      if (unread(source, next.source)) return { state: 'late', say: t('gsJustNow') }
      put(next)
      const trouble = next.source && sourceTrouble(next.source)
      return trouble
        ? { state: 'bad', say: t(trouble, words), reason: next.source?.failure }
        : { state: 'ok', say: t('gsArrives', words) }
    },
  }
}
const keyFix = {
  umami: 'gsCopyAgain',
  plausible: 'gsPlausibleFix',
  matomo: 'gsMatomoFix',
  cloudflare: 'gsCloudflareFix',
} as const satisfies Record<SourceKind, Label>
