import { useEffect, type ReactNode } from 'react'
import { Button, Notice, Segments, type SymbolName } from '@crawlfoundry/ui'
import {
  ConnectCard,
  LetterPicture,
  OwnLine,
  QuietWay,
  SourceCard,
  SourceRow,
  SourcesPicture,
  type ConnectTile,
  type PictureFeed,
  type PicturePanel,
  type SourceEntry,
} from '@crawlfoundry/ui/setup'
import { linkStops } from './admin-checks.ts'
import { limitText } from './connect-parts.tsx'
import { useSessionPage, type Shell } from './context.ts'
import { Stage, Unread, useFlow, usePictureApp } from './first-setup-stage.tsx'
import { useWindows } from './first-setup-windows.tsx'
import { useMailSettings } from './mail-store.ts'
import type { Label } from './messages.ts'
import { providerNames } from './provider-store.ts'
import { setupReturn } from './setup-return.ts'
import type { SetupData } from './setup-state.ts'
import {
  configured,
  liveOf,
  offersPart,
  sourceIcons,
  sourceNames,
  supplyOf,
  suppliersOf,
  type ConnectPart,
  type Provider,
  type SourcePart,
  type Supply,
  type Way,
} from './setup-supply.ts'

// Own accesses with a line of their own, the recommended one first. The others stand small below.
const own = {
  seo: ['dataforseo', 'seranking'],
  ai: ['openrouter'],
  mail: ['mail'],
} as const satisfies Record<SourcePart, readonly Provider[]>
const more = {
  seo: [],
  ai: ['openai', 'anthropic', 'gemini', 'perplexity'],
  mail: [],
} as const satisfies Record<SourcePart, readonly Provider[]>
const without = { seo: 'fsSeoWithout', ai: 'fsAiWithout', mail: 'fsMailWithout' } as const
const what = { seo: 'fsSeoWhat', ai: 'fsAiWhat', mail: 'fsMailWhat' } as const
const ownText = {
  dataforseo: 'fsSeoBest',
  seranking: 'adUseSecond',
  openrouter: 'fsAiBest',
  mail: 'fsMailBest',
} as const
const areas = { seo: 'data', ai: 'answers' } as const
// What Connect is made for. Before the link nobody knows what of it is available, and agents are
// not released yet, so these tiles promise nothing.
const preview = ['seo', 'answers', 'texts', 'mail'] as const satisfies readonly ConnectPart[]
const tiles = {
  seo: { icon: 'trend', label: 'fsSeo', text: 'fsSeoWhat' },
  // Its text names the models the server reports.
  answers: { icon: 'bot', label: 'visibility', text: 'fsGoogleAi' },
  texts: { icon: 'pages', label: 'fsTexts', text: 'fsTextsText' },
  agents: { icon: 'jobs', label: 'fsAgents', text: 'fsAgentsText' },
  mail: { icon: 'mail', label: 'fsMail', text: 'fsMailWhat' },
} as const satisfies Record<ConnectPart, { icon: SymbolName; label: Label; text: Label }>

// The models that answer through Connect. Without Gemini the answers of the Google search stand in
// its place.
const models = {
  openai: 'GPT',
  anthropic: 'Claude',
  gemini: 'Gemini',
  perplexity: 'Perplexity',
} as const
type Sources = NonNullable<SetupData['sources']['data']>
const modelsOf = (t: Shell['t'], { offersModels }: Sources) =>
  [
    ...(offersModels.includes('gemini') ? [] : [t('fsGoogleAi')]),
    ...(['openai', 'anthropic', 'gemini', 'perplexity'] as const)
      .filter((kind) => offersModels.includes(kind))
      .map((kind) => models[kind]),
  ].join(', ')

export function SourcesPage() {
  const { t } = useSessionPage()
  const { setup, wish, choose } = useFlow()
  const app = usePictureApp()
  const { window, show } = useWindows()
  const { sources: query, connect } = setup
  // Back without a connection: opening it by hand later leads to the settings again.
  useEffect(() => setupReturn.clear(), [])
  const sources = query.data
  const supply = sources && supplyOf(sources, connect.view, wish)
  if (!supply)
    return (
      <Stage
        title={t('fsSourcesTitle')}
        why={t('fsSourcesWhy')}
        picture={<SourcesPicture app={app} feeds={[]} panels={[]} />}
        set={false}
      >
        <Unread query={query} />
      </Stage>
    )
  const { parts, ready, open, offer, linked } = supply
  const next = parts.find((part) => !ready[part])
  const some = (!open && linked) || parts.some((part) => ready[part])
  const pick = (part: SourcePart, way: Way) => {
    // A link that stands is changed in its own window, which says what follows.
    if (linked && part !== 'mail') return show(areas[part])
    choose({ own: true, ways: { ...wish.ways, [part]: way } })
  }
  const allConnect = () => {
    choose({ own: false })
    const own = (['seo', 'ai'] as const).find(
      (part) => offersPart(offer, part) && supply.ways[part] === 'own',
    )
    if (linked && own) show(areas[own])
  }
  return (
    <Stage
      title={t('fsSourcesTitle')}
      why={t(whyOf(supply, next))}
      picture={
        open ? (
          <SourcesPicture app={app} feeds={feedsOf(t, supply)} panels={panelsOf(t, setup, supply)} />
        ) : (
          <Letter supply={supply} />
        )
      }
      set={some}
      blue={!!next}
      windows={window}
    >
      {open ? (
        parts.map((part) => (
          <Source
            key={part}
            part={part}
            supply={supply}
            next={next === part}
            pick={(way) => pick(part, way)}
            show={show}
          />
        ))
      ) : (
        <>
          <Connect supply={supply} sources={sources} />
          <OwnLine>
            <OwnServer supply={supply} enter={() => show('mail')} />
            <QuietWay icon="settings" label={t('fsOwnInstead')} open={() => choose({ own: true })} />
          </OwnLine>
        </>
      )}
      {open && connect.issue && <Notice alert tone="amber" title={t(connect.issue)} />}
      {open && sources.available && (
        <Button variant="ghost" className="su-more" icon="left" onClick={allConnect}>
          {t(offer.length ? 'fsAllConnect' : 'fsPairBack')}
        </Button>
      )}
    </Stage>
  )
}
function whyOf({ open, linked, offer }: Supply, next: SourcePart | undefined): Label {
  if (!next) return 'fsSourcesReady'
  if (next === 'mail') return 'fsSourcesMail'
  if (open || linked) return 'fsSourcesWhy'
  return offer.includes('mail') ? 'fsSourcesClick' : 'fsSourcesOne'
}

// The address the own mail server sends from, once it is known.
const useSender = () => useMailSettings().settings.data?.sender ?? undefined
function Letter({ supply: { offer, linked, ready, ways } }: { supply: Supply }) {
  const { t } = useSessionPage()
  const sender = useSender()
  const on = ways.mail === 'own' && ready.mail
  // Where Connect sends nothing, the letter shows what the own server would bring.
  const own = on || (linked && !offer.includes('mail'))
  return (
    <LetterPicture
      sender={on ? (sender ?? t('fsMailOwn')) : own ? t('fsLetterFrom') : undefined}
      words={{
        via: t(own ? 'fsMailOwn' : 'fsLetterVia'),
        title: t('fsLetterTitle'),
        text: t('fsLetterText'),
        asked: t('fsLetterAsked'),
        block: own ? undefined : t('fsLetterBlock'),
        ignore: t('fsLetterIgnore'),
      }}
    />
  )
}
// Below the card and of little weight, unless Connect sends no emails or the own server sends them.
function OwnServer({ supply, enter }: { supply: Supply; enter: () => void }) {
  const { t } = useSessionPage()
  const sender = useSender()
  const { offer, linked, ready, ways } = supply
  const on = ways.mail === 'own' && ready.mail
  const label = t('fsMailOwn')
  if (!on && (!linked || offer.includes('mail')))
    return <QuietWay icon="mail" label={label} text={t('fsMailOwnFor')} open={enter} />
  const word = t(on ? 'gdChange' : 'fsMailEnter')
  return (
    <SourceRow
      next={!on}
      entry={{
        icon: 'mail',
        label,
        text: !on ? t('fsMailNotNow') : sender ? t('fsMailOwnAll', { sender }) : t('fsMailOwnSends'),
        on,
        action: (
          <Button aria-label={label + ': ' + word} onClick={enter}>
            {word}
          </Button>
        ),
      }}
    />
  )
}

// Starting or watching the connection. A purchase is never agreed to here.
function useConnectAction(supply: Supply, primary: boolean): ReactNode {
  const { t, go, search } = useSessionPage()
  const { connect } = useFlow().setup
  const name = t('cnName') + ': '
  if (supply.linked)
    return (
      <Button aria-label={name + t('gdView')} onClick={() => go('/betreiber', { s: 'connect' })}>
        {t('gdView')}
      </Button>
    )
  const attempt = connect.view?.attempt
  const variant = primary ? 'primary' : 'plain'
  const word = t(connect.issue ? 'fsConnectAgain' : 'fsConnect')
  if (attempt)
    return (
      <Button
        variant={variant}
        icon="external"
        aria-label={name + t('fsConfirm')}
        href={attempt.url}
        onClick={() => {
          setupReturn.set('connect', search.from)
          location.assign(attempt.url)
        }}
      >
        {t('fsConfirm')}
      </Button>
    )
  return (
    <Button
      variant={variant}
      disabled={connect.busy}
      aria-label={name + word}
      onClick={() => {
        setupReturn.set('connect', search.from)
        connect.start()
      }}
    >
      {word}
    </Button>
  )
}

function Connect({ supply, sources }: { supply: Supply; sources: Sources }) {
  const { t, locale } = useSessionPage()
  const { view, issue } = useFlow().setup.connect
  const { connected, linked, ready, ways } = supply
  // The own mail server stands below and sends everything, so Connect does not claim emails.
  const server = ways.mail === 'own' && ready.mail
  const offer = server ? supply.offer.filter((part) => part !== 'mail') : supply.offer
  const link = liveOf(view)
  const pairing = !offer.length && !linked
  const through = t(offer.includes('mail') ? 'fsThrough' : 'fsThroughFew')
  // Local rankings follow in a later version of the relay. The link says once they are there.
  const lacks =
    offer.includes('answers') &&
    !sources.offersModels.includes('gemini') &&
    !link?.products.includes('area')
  const note = link
    ? link.state === 'paused'
      ? t('cnPaused')
      : !connected
        ? t('cnWaits')
        : link.stopped
          ? t(linkStops[link.stopped][0])
          : t('fsConnectPays', { name: link.payer, limit: limitText(link.monthlyLimit, locale) })
    : view?.attempt
      ? t('fsConnectOpen')
      : through + ' ' + t('fsPays')
  const text: Label = offer.length
    ? offer.includes('mail')
      ? 'fsConnectAll'
      : 'fsConnectText'
    : linked
      ? 'cnConnected'
      : 'fsPairText'
  return (
    <ConnectCard
      title={t('cnName')}
      text={t(text)}
      introduction={
        pairing || offer.length
          ? undefined
          : t(connected && view?.reachable === false ? 'cnSilent' : 'fsPairWaiting')
      }
      tip={linked ? through + (lacks ? ' ' + t('fsConnectLacks') : '') : undefined}
      connected={connected}
      preview={pairing}
      tiles={(pairing ? preview : offer).map((id): ConnectTile => ({
        id,
        icon: tiles[id].icon,
        label: t(tiles[id].label),
        text: t(id === 'answers' ? 'fsAnswersWhat' : tiles[id].text),
        ...(id === 'answers' && !pairing && { text: modelsOf(t, sources) }),
        ...(id === 'seo' && {
          suppliers: suppliersOf(sources).map(({ name, text }) => ({ name, text: t(text) })),
        }),
        ...(id === 'mail' && !pairing && { tip: t('fsMailTip') }),
      }))}
      mails={[t('fsLetterShort'), t('fsAuditDone')]}
      note={issue ? t(issue) : note}
      refused={!!issue}
      action={useConnectAction(supply, !connected)}
    />
  )
}

function Source({
  part,
  supply,
  next,
  pick,
  show,
}: {
  part: SourcePart
  supply: Supply
  next: boolean
  pick: (way: Way) => void
  show: ReturnType<typeof useWindows>['show']
}) {
  const { t } = useSessionPage()
  const { sources } = useFlow().setup
  const { offer, ways, ready, connected } = supply
  const viaConnect = ways[part] === 'connect'
  const others = more[part]
  const action = useConnectAction(supply, next)
  const has = (...wanted: Provider[]) => !!sources.data && configured(sources.data, ...wanted)
  const kept = has(...own[part], ...others)
  const named = part === 'seo' && sources.data ? suppliersOf(sources.data) : []
  const connect = (): SourceEntry => ({
    label: t('cnName'),
    text: kept ? t('fsKept') : named.length ? named.map(({ name }) => name).join(', ') : t(what[part]),
    ...(part === 'mail' && { tip: t('fsMailTip') }),
    on: connected,
    action,
  })
  const access = (id: keyof typeof ownText, index: number): SourceEntry => {
    const name = t(id === 'mail' ? 'fsMailServer' : providerNames[id])
    const on = has(id)
    const word = t(on ? 'gdView' : 'prvSetUp')
    return {
      label: name,
      text: t(on ? 'cnConnected' : ownText[id]),
      icon: sourceIcons[part],
      on,
      action: (
        <Button
          variant={next && !index ? 'primary' : on ? 'ghost' : 'plain'}
          aria-label={name + ': ' + word}
          onClick={() => show(id)}
        >
          {word}
        </Button>
      ),
    }
  }
  // Without an offer there is nothing to choose, so the line says what the source is for.
  const free = offersPart(offer, part)
  return (
    <SourceCard
      id={part}
      icon={sourceIcons[part]}
      label={t(sourceNames[part])}
      text={sources.data?.available ? undefined : t(ready[part] ? 'fsReady' : without[part])}
      ready={ready[part]}
      next={next}
      pick={
        free && (
          <Segments
            label={t(sourceNames[part])}
            value={ways[part]}
            options={[
              { value: 'connect', label: t('fsConnectShort') },
              { value: 'own', label: t('fsOwn') },
            ]}
            change={pick}
          />
        )
      }
      entries={viaConnect ? [connect()] : own[part].map(access)}
      more={
        viaConnect
          ? []
          : others.map((id) => ({
              id,
              label: t(providerNames[id]),
              icon: sourceIcons[part],
              on: has(id),
              open: () => show(id),
            }))
      }
      note={viaConnect && part === 'ai' ? { icon: 'wallet', text: t('fsAiPaid') } : undefined}
    />
  )
}

function feedsOf(t: Shell['t'], { parts, ways, ready }: Supply): PictureFeed[] {
  return parts.map((part) => ({
    label: t(sourceNames[part]),
    text: t(ways[part] === 'connect' ? 'fsConnectShort' : ready[part] ? 'fsOwn' : 'fsOpen'),
    on: ready[part],
    ...(ways[part] === 'own' && { icon: ready[part] ? sourceIcons[part] : 'plus' }),
  }))
}
// What this page promises also stands on the right.
function panelsOf(t: Shell['t'], setup: SetupData, supply: Supply): PicturePanel[] {
  const { ready, offer, ways } = supply
  const sources = setup.sources.data
  const state = (on: boolean) => (on ? ('ready' as const) : ('missing' as const))
  const models = offer.includes('agents') || ways.ai === 'own'
  const agents = sources?.uses.agents !== 'missing'
  const texts = sources?.uses.texts !== 'missing'
  return [
    { label: t('rankings'), icon: 'trend', art: 'lines', state: state(ready.seo) },
    { label: t('visibility'), icon: 'bot', art: 'lines', state: state(ready.ai) },
    { label: t('backlinks'), icon: 'link', art: 'links', state: state(ready.seo) },
    ...(models
      ? [{ label: t('fsTexts'), icon: 'pages', art: 'texts', state: state(texts) } as const]
      : []),
    models && setup.modules.data?.enabled.includes('agents')
      ? { label: t('fsAgents'), icon: 'jobs', art: 'agents', state: state(agents) }
      : { label: t('audit'), icon: 'audit', art: 'audit', state: 'ready' },
    {
      label: t('fsMails'),
      icon: 'mail',
      art: 'mails',
      state: state(ready.mail),
      mails: [t('fsAuditDone'), t('fsReportDone')],
    },
  ]
}
