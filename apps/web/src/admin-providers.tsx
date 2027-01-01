import { useState } from 'react'
import { Button, DataTable, Dialog, Panel, State, type SymbolName } from '@crawlfoundry/ui'
import type { ConnectProduct } from '@crawlfoundry/contracts/connect-installation'
import type { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { ProviderKind, ProviderSetting } from '@crawlfoundry/contracts/provider-settings'
import { githubState, linkStops, marketDown, providerState, type Check } from './admin-checks.ts'
import { ConnectEntry, LinkState, SourceDialog, liveLink } from './admin-connect.tsx'
import { AgentModelsPanel } from './admin-agent-models.tsx'
import { AdminMail } from './admin-mail.tsx'
import { useLocalChat } from './local-chat.tsx'
import { MarketNotice } from './admin-market.tsx'
import { Refresh, Row, StateText, Two } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import type { Connect } from './connect-api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { SourceTable, useDataSources } from './data-sources.tsx'
import { docsLink } from './docs-links.ts'
import { AccessTransfer } from './supplier-access.tsx'
import { AccessSetUp } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { providerKinds, providerNames } from './provider-store.ts'
import { useGithubSetup } from './repository-api.ts'
import { setupWords, type ProviderSetupWord } from './setup-words.ts'

const uses: Record<ProviderKind, Label> = {
  dataforseo: 'adUseMarket',
  seranking: 'adUseSecond',
  autocomplete: 'adUseIdeas',
  openai: 'adUseVisibility',
  gemini: 'adUseVisibility',
  anthropic: 'adUseVisibility',
  perplexity: 'adUseVisibility',
  openrouter: 'adUseMany',
  crux: 'adUseSpeed',
  bing: 'adUseBing',
  google: 'adUseGoogle',
}
const unpriced = new Set<string>(['autocomplete', 'crux', 'bing', 'google'] satisfies ProviderKind[])
// `answers`: replies of AI models bought from the balance or with the own keys below.
type Line = { kind: ProviderKind | 'answers'; item: ProviderSetting | undefined }
const limitOf = ({ item }: Line, key: string) => {
  const value = item?.settings[key]
  return typeof value === 'number' ? value : 0
}

const acts = {
  new: ['prvSetUp', 'plus'],
  edit: ['prvEdit', 'settings'],
  view: ['gdView', 'eye'],
  next: ['next', 'next'],
} as const satisfies Record<string, readonly [Label, SymbolName]>
// An access that every website of the installation uses.
function Access({
  name,
  use,
  state,
  known,
  open,
}: {
  name: string
  use: string
  state: Check
  known: boolean
  open: () => void
}) {
  return (
    <Row top={name} sub={use}>
      <StateText check={state} />
      <Edit act={known ? 'view' : 'new'} name={name} open={open} />
    </Row>
  )
}
// The word leaves on a small screen, the name stays for assistive technology.
function Edit({ act, name, open }: { act: keyof typeof acts; name: string; open: () => void }) {
  const { t } = useSessionPage()
  const [word, icon] = acts[act]
  return (
    <Button icon={icon} aria-label={t(word) + ': ' + name} onClick={open}>
      <span>{t(word)}</span>
    </Button>
  )
}
const actOf = ({ item }: Line) => {
  // Stored without a limit: the way goes on where it stopped.
  return item?.settings.monthlyLimitCents === 0 ? 'next' : item ? 'view' : 'new'
}

const seoProducts: ConnectProduct[] = [
  'keywordMetrics',
  'organic',
  'keywordDiscovery',
  'area',
  'areaMaps',
  'localKeywordMetrics',
  'businessProfiles',
  'visibility_app',
  'domainSnapshot',
  'marketLinks',
]
function BalanceState({ connect, answers }: { connect: Connect; answers: boolean }) {
  const { t } = useSessionPage()
  const link = liveLink(connect.view)
  if (!connect.view || !link) return <span className="state-text amber">{t('cnEnded')}</span>
  if (link.state === 'active' && connect.view.reachable) {
    if (link.contactAt === null) return <span className="state-text neutral">{t('cnReconnecting')}</span>
    if (link.stopped) return <span className="state-text amber">{t(linkStops[link.stopped][0])}</span>
    const offered = answers
      ? link.products.includes('visibility')
      : seoProducts.some((product) => link.products.includes(product))
    if (!offered) return <span className="state-text amber">{t('cnNoShare')}</span>
    // The overview names the visibility product, but not which models it covers.
    if (answers) return <span className="state-text neutral">{t('cnConnected')}</span>
  }
  return <LinkState view={connect.view} link={link} />
}

// Every access of the installation in one place. What is set up comes first.
export function AdminProviders({ admin }: { admin: Admin }) {
  const { t, locale, search, go } = useSessionPage()
  const [open, setOpen] = useState<'data' | 'answers'>()
  // The address names the open setup, so a reload and the way back from the provider end here again.
  const word = setupWords.providers.find((item) => item === search.setup)
  const show = (setup?: ProviderSetupWord, sheet?: number, replace = true) =>
    go('/betreiber', { s: 'providers', ...(setup && { setup }), ...(sheet && { sheet }) }, replace)
  const edit = (kind: ProviderSetupWord) => show(kind, undefined, false)
  const { providers, connect } = admin
  const { data: github } = useGithubSetup()
  // Only an installation of its own reaches a model beside it.
  const local = useLocalChat(!!providers && providers.directMarket !== false)
  const { view } = connect
  // SEO data comes from the balance. The own account rests meanwhile.
  const bought = view?.sources.data.source === 'connect'
  const answered = view?.sources.answers.source === 'connect'
  const link = liveLink(view)
  const itemOf = (kind: ProviderKind) => providers?.items.find((item) => item.kind === kind)
  // With both suppliers of SEO data the table of who delivers first takes the place of their lines.
  const pair = !bought && !link && !!itemOf('dataforseo') && !!itemOf('seranking')
  const { sources, choose } = useDataSources(undefined, pair)
  const table = pair && !!sources?.second
  const lines: Line[] = providerKinds
    .filter(
      (kind) => (kind !== 'dataforseo' && kind !== 'seranking') || providers?.directMarket !== false,
    )
    .filter((kind) => !table || (kind !== 'dataforseo' && kind !== 'seranking'))
    .map((kind) => ({ kind, item: itemOf(kind) }))
  const market = marketDown(providers)
  const file = (kind: Line['kind']) => kind !== 'answers' && !!providers?.fallback.includes(kind)
  const balance = (kind: Line['kind']) =>
    kind === 'answers' ? answered : bought && kind === 'dataforseo'
  // Own keys that only serve AI visibility rest while the balance pays for the answers.
  const resting = (kind: Line['kind']) => answered && (kind === 'anthropic' || kind === 'perplexity')
  const inUse = ({ kind, item }: Line) => !!item || file(kind) || balance(kind)
  const used: Line[] = lines.filter(inUse)
  if (answered || link) used.push({ kind: 'answers', item: undefined })
  const others = lines.filter((line) => !inUse(line))
  const nameOf = (kind: Line['kind']) =>
    t(
      kind === 'answers'
        ? answered
          ? 'cnAnswersFrom'
          : 'cnAnswers'
        : balance(kind)
          ? 'cnDataFrom'
          : providerNames[kind],
    )
  const useOf = (kind: Line['kind']) =>
    t(kind === 'answers' ? 'cnAnswersUse' : resting(kind) ? 'cnAnswersRest' : uses[kind])
  // One limit covers both. Each line shows its own share of the month.
  const answersCents = view?.uses.visibility ?? 0
  const both = bought && answered
  const spent = (kind: Line['kind']) =>
    kind === 'answers' ? answersCents : (view?.monthCents ?? 0) - (both ? answersCents : 0)
  const beside = (kind: DataSupplier) => {
    const line = { kind, item: itemOf(kind) }
    return {
      tool: (
        <Button
          variant="ghost"
          icon="settings"
          aria-label={t('gdView') + ': ' + t(providerNames[kind])}
          onClick={() => edit(kind)}
        />
      ),
      state: (
        <>
          <StateText
            check={providerState(line.item, false, kind === 'dataforseo' ? market : undefined)}
          />
          <span className="sub">
            {t('dsUsed', {
              used: euro(line.item?.usage.monthCents ?? 0, locale),
              limit: euro(limitOf(line, 'monthlyLimitCents'), locale),
            })}
          </span>
        </>
      ),
    }
  }
  const rest = (
    <ul className="ad-rows">
      {others.map(({ kind }) => (
        <Row key={kind} top={nameOf(kind)} sub={useOf(kind)}>
          <Button
            icon="plus"
            aria-label={t('prvSetUp') + ': ' + nameOf(kind)}
            onClick={() => {
              if (kind !== 'answers') edit(kind)
            }}
          >
            {t('prvSetUp')}
          </Button>
        </Row>
      ))}
    </ul>
  )
  const unread = (
    <State
      kind="error"
      title={t('adUnread')}
      description={t('adPartlyText')}
      action={<Refresh admin={admin} />}
    />
  )
  const list = (
    <>
      <DataTable<Line>
        caption={t('adData')}
        rows={used}
        identify={({ kind }) => kind}
        empty={null}
        columns={[
          {
            id: 'name',
            title: t('prvProvider'),
            mobile: true,
            sort: ({ kind }) => nameOf(kind),
            display: ({ kind }) => <Two top={nameOf(kind)} sub={useOf(kind)} />,
          },
          {
            id: 'month',
            title: t('adMonthUsed'),
            numeric: true,
            sort: ({ kind, item }) => (balance(kind) ? spent(kind) : (item?.usage.monthCents ?? 0)),
            display: (line) =>
              balance(line.kind) && view ? (
                <Two
                  top={euro(spent(line.kind), locale)}
                  {...(link && {
                    sub: t(both ? 'cnLimitShared' : 'adOfLimit', {
                      limit: euro(link.monthlyLimit, locale),
                    }),
                  })}
                />
              ) : line.item && !unpriced.has(line.kind) ? (
                <Two
                  top={euro(line.item.usage.monthCents, locale)}
                  sub={t('adOfLimit', { limit: euro(limitOf(line, 'monthlyLimitCents'), locale) })}
                />
              ) : (
                '–'
              ),
          },
          {
            id: 'state',
            title: t('adConnection'),
            mobile: true,
            display: ({ kind, item }) => {
              if (balance(kind)) return <BalanceState connect={connect} answers={kind === 'answers'} />
              if (kind === 'answers') return t('cnOwn')
              const down = kind === 'dataforseo' ? market : undefined
              return (
                <span className="cell-label">
                  <StateText check={providerState(item, file(kind), down)} />
                  {!down && item?.testedAt && (
                    <span className="sub">{displayDate(item.testedAt, locale)}</span>
                  )}
                </span>
              )
            },
          },
          {
            id: 'act',
            title: '',
            mobile: true,
            display: ({ kind, item }) => (
              <span className="actions end">
                {(kind === 'answers' || (kind === 'dataforseo' && (bought || link))) && (
                  <Button
                    icon="refresh"
                    aria-label={t('cnSource') + ': ' + t(kind === 'answers' ? 'cnAnswers' : 'cnData')}
                    onClick={() => setOpen(kind === 'answers' ? kind : 'data')}
                  >
                    <span className="desktop">{t('cnSource')}</span>
                  </Button>
                )}
                {!balance(kind) && kind !== 'answers' && (
                  <Edit
                    act={actOf({ kind, item })}
                    name={t(providerNames[kind])}
                    open={() => edit(kind)}
                  />
                )}
              </span>
            ),
          },
        ]}
      />
      {others.length > 0 &&
        (used.length ? (
          <details className="ad-more">
            <summary>
              {others.length === 1 ? t('adOneProvider') : t('adMoreProviders', { count: others.length })}
            </summary>
            {rest}
          </details>
        ) : (
          rest
        ))}
    </>
  )
  return (
    <>
      {!providers?.cloudMarket && <ConnectEntry connect={connect} />}
      {providers?.cloudMarket && (
        <Panel title={t('adCloudSeo')}>
          <ul className="ad-rows">
            {(['dataforseo', 'seranking'] as const).map((kind) => (
              <Row key={kind} top={nameOf(kind)} sub={useOf(kind)}>
                <span className="sub">
                  {t(
                    providers.cloudMarket === 'missing'
                      ? 'adCloudMissing'
                      : kind === 'dataforseo'
                        ? 'adCloudTariff'
                        : 'adCloudSeparate',
                  )}
                </span>
                <Button
                  onClick={() => edit(kind)}
                  aria-label={
                    t(providers.cloudMarket === 'missing' ? 'prvSetUp' : 'adAccessChange') +
                    ': ' +
                    nameOf(kind)
                  }
                >
                  {t(providers.cloudMarket === 'missing' ? 'prvSetUp' : 'adAccessChange')}
                </Button>
              </Row>
            ))}
          </ul>
        </Panel>
      )}
      <Panel title={t('adData')} className="ad-list">
        {!providers ? (
          unread
        ) : (
          <>
            <MarketNotice
              t={t}
              market={market}
              busy={admin.busy}
              refresh={() => {
                admin.refresh().catch(() => undefined)
              }}
            />
            {table ? <SourceTable sources={sources} choose={choose} head={beside} /> : list}
          </>
        )}
      </Panel>
      {table && (
        <Panel title={t('dsOther')} className="ad-list">
          {list}
        </Panel>
      )}
      {providers && (
        <AgentModelsPanel
          account={providers.items.find((item) => item.kind === 'openrouter')}
          setUp={() => edit('openrouter')}
        />
      )}
      <AdminMail admin={admin} edit={() => edit('mail')} />
      <Panel title={t('adConnections')}>
        <ul className="ad-rows">
          {providers &&
            (['google', 'bing'] as const).map((kind) => (
              <Access
                key={kind}
                name={t(kind === 'google' ? 'gxGoogle' : 'gxBing')}
                use={t(uses[kind])}
                state={providerState(itemOf(kind), file(kind))}
                known={!!itemOf(kind) || file(kind)}
                open={() => edit(kind)}
              />
            ))}
          {local.data && (
            <Access
              name={t('chatLocal')}
              use={t('chatLocalUse')}
              state={
                local.data.endpoint
                  ? { state: 'adWorks', tone: 'teal' }
                  : { state: 'prvOff', tone: 'neutral' }
              }
              known={!!local.data.endpoint}
              open={() => edit('local-chat')}
            />
          )}
          {github && (
            <Access
              name="GitHub"
              use={t('adUseGithub')}
              state={githubState(github)}
              known={github.steps[0]?.state === 'done'}
              open={() => edit('github')}
            />
          )}
        </ul>
        {!providers && unread}
      </Panel>
      {open && <SourceDialog connect={connect} area={open} close={() => setOpen(undefined)} />}
      {word && providers && (
        <AccessSetUp
          key={word}
          word={word}
          returned={search.github}
          sheet={Number(search.sheet) || undefined}
          turn={(sheet) => show(word, sheet)}
          close={() => show()}
        />
      )}
    </>
  )
}

export function ConnectSuppliers() {
  const { t, locale } = useSessionPage()
  const [kind, select] = useState<'dataforseo' | 'seranking'>()
  return (
    <Panel title={t('adConnectSeo')}>
      <p>{t('adConnectInfo')}</p>
      <ul className="ad-rows">
        {(['dataforseo', 'seranking'] as const).map((item) => (
          <Row key={item} top={t(providerNames[item])}>
            <Button
              aria-label={t('adAccessChange') + ': ' + t(providerNames[item])}
              onClick={() => select(item)}
            >
              {t('adAccessChange')}
            </Button>
          </Row>
        ))}
      </ul>
      <a className="btn link" href={docsLink('connectData', locale)} target="_blank" rel="noreferrer">
        {t('adCloudAccess')}
      </a>
      {kind && (
        <Dialog
          title={t('cnName') + ' · ' + t(providerNames[kind])}
          closeLabel={t('close')}
          close={() => select(undefined)}
        >
          <AccessTransfer channel="connect" supplier={kind} />
        </Dialog>
      )}
    </Panel>
  )
}
