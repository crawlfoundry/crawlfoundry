import type { SetupServices as Services } from '@crawlfoundry/contracts/session'
import type { SymbolName } from '@crawlfoundry/ui'
import type { SetupTile } from '@crawlfoundry/ui/setup-board'
import { useSessionPage, type Shell } from './context.ts'
import type { Label } from './messages.ts'
import { inOrder, modules as known } from './module-list.ts'
import { usePaymentBoard } from './payment-board.ts'
import { ownAccesses } from './setup-accesses.ts'
import { pictureWords } from './setup-picture-words.ts'
import { servicesInOrder, serviceState, type ServiceName } from './setup-services.ts'
import type { SetupData } from './setup-state.ts'
import {
  sourceIcons,
  sourceNames,
  supplyOf,
  takesPayments,
  type Supply,
  type Wish,
} from './setup-supply.ts'
import type { SetupPage } from './setup-words.ts'
import { sourceNames as payerNames } from './top-up.tsx'

type T = Shell['t']
export type TilePage = Exclude<SetupPage, 'mode' | 'finish'>
type Tile = SetupTile<TilePage>
type Query = { isPending: boolean }
const access = { code: 'fsAnyone', approval: 'fsApprovalShort', closed: 'fsInvited' } as const
const missing = { seo: 'fsSeoMissing', ai: 'fsAiMissing', mail: 'fsMailMissing' } as const
const serviceIcons = {
  crawls: 'audit',
  suggestions: 'search',
  backup: 'layers',
  worker: 'clock',
} as const satisfies Record<ServiceName, SymbolName>
const stuck = {
  crawls: 'fsCrawlsStuck',
  suggestions: 'fsSuggestStopped',
  backup: 'fsBackupStuck',
  worker: 'fsWorkerStuck',
} as const satisfies Record<ServiceName, Label>
// Nothing is claimed about what could not be read.
const unknown = (t: T, query: Query) => t(query.isPending ? 'loading' : 'adUnread')

function servicesFact(t: T, data: Services) {
  const states = servicesInOrder.map((id) => ({ id, ...serviceState(id, data[id]) }))
  const bad = states.find(({ state }) => state === 'bad')
  if (bad) return t(stuck[bad.id])
  const count = states.filter(({ state }) => state !== 'off').length
  return count < states.length ? t('fsSomeRun', { count, all: states.length }) : t('fsAllRun')
}
function sourcesFact(t: T, supply: Supply) {
  const { all, connected, parts, ready, ways } = supply
  if (all && !supply.offer.length) return t(supply.linked ? 'cnConnected' : 'fsPairChoice')
  if (all && !connected) return t('fsNotConnected')
  const open = parts.find((part) => !ready[part])
  if (open) return t(missing[open])
  return t(
    all ? 'fsViaConnect' : parts.some((part) => ways[part] === 'connect') ? 'fsMixed' : 'fsAllOwn',
  )
}
function sourcesArt(t: T, supply: Supply): Tile['art'] {
  const { all, connected, offer, parts, ready, ways } = supply
  if (all)
    return {
      kind: 'slots',
      items: [
        {
          label: t('cnName'),
          short: t('fsConnectShort'),
          text: t(
            !offer.length
              ? 'fsPairOnly'
              : offer.includes('mail')
                ? 'fsConnectParts'
                : offer.includes('answers') && offer.includes('seo')
                  ? 'fsConnectFew'
                  : offer.includes('seo')
                    ? 'fsSeo'
                    : 'fsAi',
          ),
          on: connected,
        },
      ],
    }
  return {
    kind: 'slots',
    items: parts.map((part) => ({
      label: t(sourceNames[part]),
      text: t(ways[part] === 'connect' ? 'fsConnectShort' : ready[part] ? 'fsOwn' : 'fsOpen'),
      on: ready[part],
      ...(ways[part] === 'own' && { icon: ready[part] ? sourceIcons[part] : 'plus' }),
    })),
  }
}

const paymentsTile = (t: T, provider: keyof typeof payerNames | undefined): Tile => ({
  id: 'payments',
  label: t('fsPayments'),
  ready: !!provider,
  fact: t(provider ? 'fsPaid' : 'fsUnpaid'),
  art: {
    kind: 'slots',
    items: [
      {
        label: provider ? payerNames[provider] : t('fsPayer'),
        text: t(provider ? 'fsLive' : 'fsOpen'),
        on: !!provider,
        icon: provider ? 'wallet' : 'plus',
      },
    ],
  },
})
function legalTile(t: T, registration: SetupData['registration']): Tile {
  const links = registration.data?.links
  const items = (['imprint', 'privacy', 'terms'] as const).map((page) => ({ page, on: !!links?.[page] }))
  const count = items.filter(({ on }) => on).length
  return {
    id: 'legal',
    label: t('fsLegal'),
    ready: count > 0,
    fact: !registration.data
      ? unknown(t, registration)
      : count
        ? t('fsLinksOf', { count })
        : t('fsNoLinks'),
    art: { kind: 'papers', items },
  }
}
function servicesTile(t: T, services: SetupData['services']): Tile {
  const states = servicesInOrder.map((id) => ({
    id,
    state: services.data && serviceState(id, services.data[id]).state,
  }))
  return {
    id: 'services',
    label: t('fsServices'),
    ready: states.every(({ state }) => state && state !== 'bad'),
    fact: services.data ? servicesFact(t, services.data) : unknown(t, services),
    art: {
      kind: 'lamps',
      items: states.map(({ id, state = 'off' }) => ({
        icon: serviceIcons[id],
        state: state === 'bad' || state === 'off' ? state : 'on',
      })),
    },
  }
}
function providersTile(t: T, sources: Query, own: ReturnType<typeof ownAccesses> | undefined): Tile {
  const joined = own?.filter(({ on }) => on).length ?? 0
  return {
    id: 'providers',
    label: t('fsProviders'),
    ready: joined > 0,
    fact: !own
      ? unknown(t, sources)
      : joined
        ? t('fsConnectedOf', { count: joined, all: own.length })
        : t('fsNoneConnected'),
    art: {
      kind: 'lamps',
      items: (own ?? []).map(({ icon, on }) => ({ icon, state: on ? 'on' : 'off' })),
    },
  }
}

// What applies in this installation, one tile for each page of the setup.
export function useTiles(setup: SetupData, wish: Wish = {}): Tile[] {
  const { t, data } = useSessionPage()
  const board = usePaymentBoard().query.data?.board
  const { mode, modules, registration, services, sources, connect } = setup
  const live = board?.accounts.find((account) => account.mode === 'live' && !account.retiredAt)
  const supply = sources.data && supplyOf(sources.data, connect.view, wish)
  const way = registration.data?.chosen ?? registration.data?.way
  const enabled = modules.data?.enabled ?? []
  const all = inOrder(modules.data?.available ?? [])
  const own = sources.data && supply && ownAccesses(sources.data, supply, enabled, setup.github.on)
  const site = data.sites[0]?.domain
  const tiles: (Tile | false)[] = [
    {
      id: 'modules',
      label: t('fsModules'),
      ready: enabled.length > 0,
      fact: modules.data
        ? t('fsModulesOf', { count: enabled.length, all: all.length })
        : unknown(t, modules),
      art: {
        kind: 'modules',
        items: all.map((feature) => ({ icon: known[feature].icon, on: enabled.includes(feature) })),
      },
    },
    {
      id: 'registration',
      label: t('fsAccess'),
      ready: !!way,
      fact: way ? t(access[way]) : unknown(t, registration),
      art: { kind: 'door', access: way ?? 'closed', words: pictureWords(t) },
    },
    servicesTile(t, services),
    takesPayments(mode ?? null, live) && paymentsTile(t, live?.provider),
    {
      id: 'sources',
      label: t('fsSources'),
      ready: !!supply?.parts.every((part) => supply.ready[part]),
      fact: supply ? sourcesFact(t, supply) : unknown(t, sources),
      art: supply ? sourcesArt(t, supply) : { kind: 'slots', items: [] },
    },
    providersTile(t, sources, own),
    legalTile(t, registration),
    {
      id: 'website',
      label: t('fsSite'),
      ready: !!site,
      fact: site ?? t('fsNoSite'),
      art: { kind: 'site', on: !!site },
    },
  ]
  return tiles.filter((tile): tile is Tile => !!tile)
}
