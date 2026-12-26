import { useState } from 'react'
import { Button, DataTable, PageHeader, Panel, State } from '@crawlfoundry/ui'
import type { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { ProviderKind, ProviderSetting } from '@crawlfoundry/contracts/provider-settings'
import { mailState, marketDown, providerState } from './admin-checks.ts'
import { ConnectEntry, LinkState, SourceDialog, liveLink } from './admin-connect.tsx'
import { AgentModelsPanel } from './admin-agent-models.tsx'
import { MailDialog } from './admin-mail.tsx'
import { MarketNotice } from './admin-market.tsx'
import { Refresh, Row, StateText, Two } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import type { Connect } from './connect-api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { SourceTable, useDataSources } from './data-sources.tsx'
import { ProviderSetUp, providerKinds, providerNames } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'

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
}
const unpriced = new Set<string>(['autocomplete', 'crux', 'bing'] satisfies ProviderKind[])
// `answers`: replies of AI models bought from the balance or with the own keys below.
type Line = { kind: ProviderKind | 'answers'; item: ProviderSetting | undefined }
const limitOf = ({ item }: Line, key: string) => {
  const value = item?.settings[key]
  return typeof value === 'number' ? value : 0
}

// The word leaves on a small screen, the name stays for assistive technology.
function Edit({ stored, name, open }: { stored: boolean; name: string; open: () => void }) {
  const { t } = useSessionPage()
  const label = t(stored ? 'prvEdit' : 'prvSetUp')
  return (
    <Button icon={stored ? 'settings' : 'plus'} aria-label={label + ': ' + name} onClick={open}>
      <span className="desktop">{label}</span>
    </Button>
  )
}

function BalanceState({ connect }: { connect: Connect }) {
  const { t } = useSessionPage()
  const link = liveLink(connect.view)
  if (!connect.view || !link) return <span className="state-text amber">{t('cnEnded')}</span>
  return <LinkState view={connect.view} link={link} />
}

// Every access of the installation in one place. What is set up comes first.
export function AdminProviders({ admin }: { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const [open, setOpen] = useState<ProviderKind | 'mail' | 'data' | 'answers'>()
  const { providers, mail, connect } = admin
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
          aria-label={t('prvEdit') + ': ' + t(providerNames[kind])}
          onClick={() => setOpen(kind)}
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
          <Button icon="plus" onClick={() => setOpen(kind)}>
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
              if (balance(kind)) return <BalanceState connect={connect} />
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
                  <Edit stored={!!item} name={t(providerNames[kind])} open={() => setOpen(kind)} />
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
      <PageHeader title={t('adProviders')} />
      <ConnectEntry connect={connect} />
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
          setUp={() => setOpen('openrouter')}
        />
      )}
      <Panel title={t('adConnections')}>
        {mail ? (
          <ul className="ad-rows">
            <Row top={t('mailTitle')} sub={mail.host ?? t('mailOff')}>
              <StateText check={mailState(mail)} />
              <Edit stored={mail.configured} name={t('mailTitle')} open={() => setOpen('mail')} />
            </Row>
          </ul>
        ) : (
          unread
        )}
      </Panel>
      {open === 'mail' ? (
        <MailDialog close={() => setOpen(undefined)} />
      ) : open === 'data' || open === 'answers' ? (
        <SourceDialog connect={connect} area={open} close={() => setOpen(undefined)} />
      ) : (
        open && <ProviderSetUp key={open} kind={open} close={() => setOpen(undefined)} />
      )}
    </>
  )
}
