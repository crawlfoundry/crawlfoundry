import { useQuery } from '@tanstack/react-query'
import type {
  ConnectionOverview,
  ConnectionSearch,
  Service,
  SiteConnections,
} from '@crawlfoundry/contracts/connections'
import type { Provider } from '@crawlfoundry/contracts/sources'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { SymbolName } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { orgApi } from './organization-api.ts'
import { sourceName } from './source-info.tsx'

// Every website of an organization with the state of its connections.
export function useConnectionOverview(org: Organization, search: ConnectionSearch) {
  const { data, generation } = useSessionPage()
  const { organizationId, accessRevision, revision } = org
  // A first visit or a new connection renews its website, and the overview follows.
  const own = data.sites.filter((site) => site.organizationId === organizationId)
  const stamp = [accessRevision, revision, own.length, own.reduce((sum, site) => sum + site.revision, 0)]
  return useQuery<ConnectionOverview>({
    queryKey: ['connection-overview', generation, organizationId, stamp, search],
    queryFn: ({ signal }) => orgApi(data.identity.session, org).connections(search, signal),
    placeholderData: (before, previous) =>
      previous?.queryKey[2] === organizationId ? before : undefined,
    // Somebody may finish a sign-in in another window.
    refetchOnWindowFocus: true,
    retry: false,
  })
}

export const services = {
  gsc: { icon: 'search', name: 'googleSearch', text: 'vbSearchText' },
  analytics: { icon: 'chart', name: 'monitoring', text: 'vbVisitorsText' },
  bing: { icon: 'globe', name: 'biTitle', text: 'vbBingText' },
  indexNow: { icon: 'bell', name: 'inTitle', text: 'vbIndexText' },
  github: { icon: 'layers', name: 'gkSection', text: 'vbGithubText' },
  programs: { icon: 'bot', name: 'vbPrograms', text: 'vbProgramsText' },
} as const satisfies Record<Service, { icon: SymbolName; name: Label; text: Label }>
export const serviceOrder = Object.keys(services) as Service[]

// The table has little room, so it names a provider in one or two words.
const shortSource = {
  tracking: 'vbOwnShort',
  umami: 'vbUmamiShort',
  matomo: 'vbMatomoShort',
  ga4: 'vbAnalyticsShort',
  plausible: 'vbPlausibleShort',
  cloudflare: 'vbCloudflareShort',
  gsc: 'vbSearchShort',
} as const satisfies Record<Provider, Label>

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()
export const shortDay = (t: Translate, locale: Locale, at: number) =>
  sameDay(at, Date.now())
    ? t('vbToday')
    : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(at)

export type Tone = 'good' | 'bad' | 'open' | 'quiet'
// What a cell of the table says and what stands in its tip.
export function serviceState(t: Translate, locale: Locale, row: SiteConnections, key: Service) {
  const { state, reason, lastSuccessAt } = row.services[key]
  const provider = key === 'analytics' && row.provider ? sourceName(t, row.provider) : undefined
  const last =
    lastSuccessAt &&
    t(key === 'indexNow' ? 'vbLastSent' : key === 'programs' ? 'vbLastUsed' : 'vbLast', {
      date: shortDay(t, locale, lastSuccessAt),
    })
  switch (state) {
    case 'off':
      return { tone: 'quiet', short: '–', long: t('vbOff') } as const
    case 'disconnected':
      return { tone: 'open', short: '', long: t('vbNot') } as const
    case 'pending':
      return {
        tone: 'quiet',
        short: t('vbWaiting'),
        long: t(key === 'indexNow' ? 'vbWaitingFile' : 'vbWaitingVisit'),
      } as const
    case 'attention': {
      const text =
        key === 'indexNow' ? 'vbIndexBroken' : reason === 'access' ? 'vbNoAccessText' : 'vbNoAnswerText'
      return {
        tone: 'bad',
        short: t(reason === 'access' ? 'vbNoAccess' : 'vbNoAnswer'),
        long: [t(text), last].filter(Boolean).join(' '),
      } as const
    }
    case 'connected': {
      const short =
        key === 'programs'
          ? String(row.programCount)
          : key === 'analytics' && row.provider
            ? t(shortSource[row.provider])
            : key === 'gsc' && lastSuccessAt
              ? shortDay(t, locale, lastSuccessAt)
              : t('vbOn')
      const long = last || t(key === 'github' || key === 'programs' ? 'vbOn' : 'vbNoData')
      return { tone: 'good', short, long: provider ? provider + ' · ' + long : long } as const
    }
  }
}
