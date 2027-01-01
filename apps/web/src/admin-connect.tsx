import { useState } from 'react'
import { Button, ChoiceCard, DataTable, Field, Icon, Loading, Panel, State } from '@crawlfoundry/ui'
import {
  ConnectProduct,
  type ConnectOrder,
  type ConnectView,
  type SupplyArea,
} from '@crawlfoundry/contracts/connect-installation'
import { Row, SubHead, Two } from './admin-parts.tsx'
import { errorLabel } from './api.ts'
import { allConnectOrders, useConnectOrders, useConnectView, type Connect } from './connect-api.ts'
import {
  Bar,
  Box,
  ConnectDialog,
  CutDialog,
  Figure,
  LimitDialog,
  limitText,
  monthOf,
  StopBox,
  useContact,
} from './connect-parts.tsx'
import { displayDate, useSessionPage } from './context.ts'
import { exportRows } from './delimited.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { LinkedField, ProviderLink } from './provider-link.tsx'
import { providerLinks } from './provider-links.ts'
import { problemStates, refusedKey } from './provider-problem.ts'
import { ownAccount } from './provider-store.ts'

type Link = NonNullable<ConnectView['link']>
// The link that still stands. An ended one only explains what happened.
export const liveLink = (view: ConnectView | undefined): Link | undefined =>
  view?.link && view.link.state !== 'ended' ? view.link : undefined

const productLabel = (product: string): Label => {
  const known = ConnectProduct.safeParse(product)
  return known.success ? `cnProduct_${known.data}` : 'cnProduct_other'
}
function linkState(view: ConnectView, link: Link): { tone: string; label: Label } {
  if (link.state === 'paused') return { tone: 'amber', label: 'cnPaused' }
  if (link.state !== 'active') return { tone: 'amber', label: 'cnWaits' }
  return view.reachable
    ? { tone: 'teal', label: 'cnConnected' }
    : { tone: 'neutral', label: 'cnReconnecting' }
}
export function LinkState({ view, link }: { view: ConnectView; link: Link }) {
  const { t } = useSessionPage()
  const { tone, label } = linkState(view, link)
  return <span className={'state-text ' + tone}>{t(label)}</span>
}

function TopUp({ link, primary }: { link: Link; primary?: boolean }) {
  const { t } = useSessionPage()
  if (!link.fundsUrl) return null
  return (
    <Button variant={primary ? 'primary' : 'plain'} href={link.fundsUrl}>
      {t('cnTopUp')}
    </Button>
  )
}

export function ConnectTopUp() {
  const link = liveLink(useConnectView().query.data)
  return link ? <TopUp link={link} primary /> : null
}

// Exactly one line says whether there is something to do. If all runs, there is none.
export function ConnectTrouble({ connect }: { connect: Connect }) {
  const { t } = useSessionPage()
  const { view, busy, run, start, issue } = connect
  const link = liveLink(view)
  if (issue) return <Box icon="warning" tone="amber" title={t(issue)} text={t('cnName')} />
  if (!view || !link) return null
  if (link.state === 'restored')
    return (
      <Box
        icon="warning"
        tone="amber"
        title={t('cnRestored')}
        text={t('cnRestoredText')}
        act={
          <Button disabled={busy} onClick={() => run({ action: 'confirm', link: link.id })}>
            {t('cnConfirm')}
          </Button>
        }
      />
    )
  if (link.state === 'copied')
    return (
      <Box
        icon="warning"
        tone="amber"
        title={t('cnCopied')}
        text={[t('cnCopiedText'), t('cnReconnectTracking'), t('cnTrackingCleanup')].join(' ')}
        act={
          <Button disabled={busy} onClick={start}>
            {t('cnAgain')}
          </Button>
        }
      />
    )
  if (link.state === 'paused')
    return <Box icon="warning" tone="amber" title={t('cnPaused')} text={t('cnPausedText')} />
  if (!view.reachable)
    return (
      <Box
        icon="refresh"
        tone="neutral"
        title={t('cnSilent')}
        text={t('cnSilentText', { count: view.waiting })}
      />
    )
  if (link.stopped)
    return (
      <StopBox
        reason={link.stopped}
        act={
          link.stopped === 'held'
            ? link.fundsUrl && <Button href={link.fundsUrl}>{t('cnShowFunds')}</Button>
            : (link.stopped === 'debt' || link.stopped === 'balance') && <TopUp link={link} primary />
        }
      />
    )
  return null
}
export function ConnectStart({ connect }: { connect: Connect }) {
  const { t } = useSessionPage()
  const { view, busy, issue, start, run } = connect
  if (!view?.available) return null
  const { attempt, link } = view
  const title = attempt ? 'cnOpenRequest' : link ? 'cnEnded' : 'cnPitch'
  const text = attempt
    ? 'cnOpenRequestText'
    : link
      ? link.ended === 'payer'
        ? 'cnEndedByPayer'
        : 'cnEndedText'
      : 'cnPitchText'
  return (
    <Panel className="cn-start">
      <div className="cn-pitch">
        <h2>{t(title)}</h2>
        <p>{t(text)}</p>
        {link && (
          <p>
            {t('cnCutTracking')} {t('cnTrackingCleanup')}
          </p>
        )}
        {link?.ended === 'installation' && <p className="sub">{t('cnCutOffline')}</p>}
        {issue && <p role="alert">{t(issue)}</p>}
        <div className="actions">
          {attempt ? (
            <>
              <Button variant="primary" icon="external" href={attempt.url}>
                {t('cnOpenRequestGo')}
              </Button>
              <Button disabled={busy} onClick={() => run({ action: 'cancel' })}>
                {t('cancel')}
              </Button>
            </>
          ) : (
            <Button variant="primary" icon="link" disabled={busy} onClick={start}>
              {t(link ? 'cnAgain' : 'cnConnect')}
            </Button>
          )}
        </div>
      </div>
      {!link && !attempt && (
        <ol className="cn-how">
          <li>{t('cnStepClick')}</li>
          <li>{t('cnStepConfirm')}</li>
          <li>{t('cnStepBack')}</li>
        </ol>
      )}
    </Panel>
  )
}
// One line on the page of the providers. Everything else is one level deeper.
export function ConnectEntry({ connect }: { connect: Connect }) {
  const { t, locale, go, href } = useSessionPage()
  const { view } = connect
  const link = liveLink(view)
  if (!view || !link) return <ConnectStart connect={connect} />
  return (
    <>
      <ConnectTrouble connect={connect} />
      <Panel className="cn-entry">
        <Button
          variant="row"
          href={href('/betreiber', { s: 'connect' })}
          onClick={() => go('/betreiber', { s: 'connect' })}
        >
          <span className="tile teal">
            <Icon name="wallet" />
          </span>
          <Two
            top={t('cnName')}
            sub={t('cnEntryText', {
              balance: link.availableCents === null ? '–' : euro(link.availableCents, locale),
              used: euro(view.monthCents, locale),
              limit: limitText(link.monthlyLimit, locale),
              month: monthOf(view.at, locale),
            })}
          />
          <span className="ad-end">
            <LinkState view={view} link={link} />
            <Icon name="next" />
          </span>
        </Button>
      </Panel>
    </>
  )
}

// How long the balance lasts if the month goes on like this. Never guessed
// from the first days of a month.
function lasting(view: ConnectView, link: Link) {
  const days = new Date(view.at).getUTCDate()
  if (!link.availableCents || !view.monthCents || days < 5) return undefined
  return Math.floor(link.availableCents / (view.monthCents / days))
}
type Open = { kind: 'limit' } | { kind: 'cut' } | { kind: 'org'; id: string }

export function AdminConnect({ connect }: { connect: Connect }) {
  const { t } = useSessionPage()
  const { query, view } = connect
  const link = liveLink(view)
  return (
    <>
      <SubHead to={{ s: 'providers' }} title={t('cnName')} sub={t('cnPitch')} />
      {query.isError && !view ? (
        <Panel>
          <State
            kind="error"
            title={t(errorLabel(query.error))}
            action={
              <Button
                icon="refresh"
                onClick={() => {
                  query.refetch().catch(() => undefined)
                }}
              >
                {t('retry')}
              </Button>
            }
          />
        </Panel>
      ) : !view ? (
        <Loading label={t('loading')} />
      ) : link ? (
        <Linked connect={connect} view={view} link={link} />
      ) : view.available ? (
        <ConnectStart connect={connect} />
      ) : (
        <Unavailable />
      )}
    </>
  )
}

// Nothing to connect to, or the former pairing still pays.
function Unavailable() {
  const { t, go, href, formerConnect } = useSessionPage()
  const to = { s: 'providers' } as const
  return (
    <Panel>
      {formerConnect ? (
        <State icon="wallet" title={t('cnFormer')} description={t('cnFormerText')} />
      ) : (
        <State
          icon="wallet"
          title={t('cnNotHere')}
          description={t('cnNotHereText')}
          action={
            <Button variant="primary" href={href('/betreiber', to)} onClick={() => go('/betreiber', to)}>
              {t('cnToProviders')}
            </Button>
          }
        />
      )}
    </Panel>
  )
}

function Linked({ connect, view, link }: { connect: Connect; view: ConnectView; link: Link }) {
  const { t, locale } = useSessionPage()
  const [open, setOpen] = useState<Open>()
  const { act, busy, issue, clear } = connect
  const contact = useContact()
  const month = monthOf(view.at, locale)
  const days = lasting(view, link)
  const uses = Object.entries(view.uses).sort((a, b) => b[1] - a[1])
  const most = uses[0]?.[1] ?? 0
  const org = open?.kind === 'org' ? view.organizations.find((o) => o.id === open.id) : undefined
  const close = () => {
    clear()
    setOpen(undefined)
  }
  const show = (next: Open) => {
    clear()
    setOpen(next)
  }
  const run = (action: Parameters<Connect['act']>[0]) => {
    act(action)
      .then((result) => {
        if (result && !result.issue) setOpen(undefined)
      })
      .catch(() => undefined)
  }
  return (
    <>
      <ConnectTrouble connect={open ? { ...connect, issue: undefined } : connect} />
      <div className="cn-two">
        <Figure
          title={t('cnBalance')}
          icon="wallet"
          value={link.availableCents === null ? '–' : euro(link.availableCents, locale)}
          note={
            link.stopped === 'held'
              ? t('cnLocked')
              : link.availableCents === 0
                ? t('cnNothingYet')
                : days === undefined
                  ? t('cnAvailable')
                  : t('cnLasts', { days })
          }
          end={!!link.availableCents && <TopUp link={link} />}
        />
        <Figure
          title={t('cnMonth', { month })}
          icon="chart"
          value={euro(view.monthCents, locale)}
          note={t('cnOfMonthLimit', { limit: limitText(link.monthlyLimit, locale) })}
          end={<Button onClick={() => show({ kind: 'limit' })}>{t('cnChangeLimit')}</Button>}
        />
      </div>
      <div className="ad-two cn-even">
        <Panel title={t('cnOrgs')}>
          <ul className="ad-rows">
            {view.organizations.map((o) => {
              const used =
                o.revision === 0 || o.limit === null
                  ? t('cnNoShare')
                  : o.limit
                    ? t('cnOrgUsed', {
                        used: euro(o.usedCents, locale),
                        limit: limitText(o.limit, locale),
                      })
                    : t('cnMeasureOnly')
              return (
                <Row key={o.id} top={o.name} sub={used}>
                  {!!o.limit && <Bar value={o.usedCents} max={o.limit} label={o.name + ': ' + used} />}
                  <Button
                    icon="edit"
                    aria-label={t('cnShareFor', { name: o.name })}
                    onClick={() => show({ kind: 'org', id: o.id })}
                  >
                    <span className="desktop">{t('cnShare')}</span>
                  </Button>
                </Row>
              )
            })}
          </ul>
        </Panel>
        <Panel title={t('cnUses')}>
          {uses.length ? (
            <ul className="ad-rows">
              {uses.map(([product, cents]) => (
                <Row key={product} top={t(productLabel(product))}>
                  <Bar value={cents} max={most} label={t(productLabel(product))} plain />
                  <span className="cn-sum">{euro(cents, locale)}</span>
                </Row>
              ))}
            </ul>
          ) : (
            <p className="cn-none">{t('cnNoUse')}</p>
          )}
        </Panel>
      </div>
      <Purchases at={view.at} waiting={!view.reachable} />
      <Panel title={t('cnLink')}>
        <ul className="ad-rows">
          <Row top={t('cnPayer')} sub={t('cnPayerAt', { name: link.payer })}>
            {link.fundsUrl && (
              <Button icon="external" href={link.fundsUrl}>
                {t('cnOpen')}
              </Button>
            )}
          </Row>
          <Row
            top={t('cnState')}
            sub={
              link.contactAt === null
                ? t('cnNever')
                : t('cnContact', { time: contact(link.contactAt, view.at) })
            }
          >
            <LinkState view={view} link={link} />
          </Row>
          <Row top={t('cnCutTitle')} sub={t('cnCutText')}>
            <Button onClick={() => show({ kind: 'cut' })}>{t('cnCut')}</Button>
          </Row>
        </ul>
      </Panel>
      {open?.kind === 'cut' && (
        <CutDialog
          title={t('cnCutTitle')}
          local
          close={close}
          busy={busy}
          error={issue}
          cut={() => run({ action: 'end', link: link.id })}
        />
      )}
      {open?.kind === 'limit' && (
        <LimitDialog
          title={t('cnLimitAll')}
          value={link.monthlyLimit}
          most={link.payerLimit}
          over={(limit) => t('cnLimitOverPayer', { limit })}
          hint={t('cnLimitHint')}
          close={close}
          busy={busy}
          error={issue}
          save={(cents) =>
            run({ action: 'limit', link: link.id, cents: cents === link.payerLimit ? null : cents })
          }
        />
      )}
      {org && (
        <LimitDialog
          key={[link.id, org.id, org.revision].join('/')}
          title={t('cnShareFor', { name: org.name })}
          value={org.revision === 0 ? null : org.limit}
          most={link.monthlyLimit}
          over={(limit) => t('cnLimitOver', { limit })}
          hint={t('cnLimitUsed', { amount: euro(org.usedCents, locale) })}
          choice
          close={close}
          busy={busy}
          error={issue}
          save={(cents) =>
            run({
              action: 'share',
              link: link.id,
              organizationId: org.id,
              cents,
              revision: org.revision,
            })
          }
        />
      )}
    </>
  )
}

function Purchases({ at, waiting }: { at: number; waiting: boolean }) {
  const { t, locale, data } = useSessionPage()
  const query = useConnectOrders(at)
  const [failed, setFailed] = useState<Label>()
  const rows = (query.data?.items ?? []).slice(0, 20)
  const price = (item: ConnectOrder) =>
    item.chargedCents === null ? (
      <Two
        top={t('cnAtMost', { amount: euro(item.maximumCents, locale) })}
        sub={t(waiting ? 'cnBuyWaits' : 'cnRunning')}
      />
    ) : item.state === 'complete' ? (
      euro(item.chargedCents, locale)
    ) : (
      <Two
        top={euro(item.chargedCents, locale)}
        sub={t(item.state === 'failed' ? 'cnFailed' : 'cnUnresolved')}
      />
    )
  function save() {
    setFailed(undefined)
    allConnectOrders(data.identity.session)
      .then((items) =>
        exportRows('connect', [
          [t('cnTime'), t('cnBuy'), t('cnOrg'), t('cnState'), t('cnPrice') + ' EUR'],
          ...items.map((item) => [
            new Date(item.acceptedAt).toISOString(),
            t(productLabel(item.product)),
            item.organization,
            item.state,
            item.chargedCents === null ? null : (item.chargedCents / 100).toFixed(2),
          ]),
        ]),
      )
      .catch((error: unknown) => setFailed(errorLabel(error)))
  }
  return (
    <Panel
      title={t('cnBuys')}
      className="cn-table"
      tools={
        rows.length > 0 && (
          <Button icon="download" onClick={save}>
            {t('cnExport')}
          </Button>
        )
      }
    >
      {failed && (
        <p className="cn-none" role="alert">
          {t(failed)}
        </p>
      )}
      {query.isError ? (
        <State kind="error" title={t(errorLabel(query.error))} />
      ) : !query.data ? (
        <Loading label={t('loading')} />
      ) : (
        <DataTable<ConnectOrder>
          caption={t('cnBuys')}
          rows={rows}
          identify={(item) => item.id}
          empty={<p className="cn-none">{t('cnNoBuys')}</p>}
          columns={[
            {
              id: 'what',
              title: t('cnBuy'),
              mobile: true,
              sort: (item) => t(productLabel(item.product)),
              display: (item) => <strong>{t(productLabel(item.product))}</strong>,
            },
            {
              id: 'org',
              title: t('cnOrg'),
              sort: (item) => item.organization,
              display: (item) => item.organization,
            },
            {
              id: 'at',
              title: t('cnTime'),
              sort: (item) => item.acceptedAt,
              display: (item) => displayDate(item.acceptedAt, locale),
            },
            {
              id: 'cents',
              title: t('cnPrice'),
              numeric: true,
              mobile: true,
              sort: (item) => item.chargedCents ?? item.maximumCents,
              display: price,
            },
          ]}
        />
      )}
    </Panel>
  )
}

// Where SEO data or the answers of AI models come from. An own key is checked before it takes over.
export function SourceDialog({
  connect,
  area,
  close,
}: {
  connect: Connect
  area: SupplyArea
  close: () => void
}) {
  const { t, data } = useSessionPage()
  const { view, act, start, clear, issue } = connect
  const answers = area === 'answers'
  const now = view?.sources[area].source ?? 'own_key'
  const stored = view?.sources.data.login ?? null
  const live = !!liveLink(view)
  const [to, setTo] = useState(now === 'connect' ? 'own_key' : 'connect')
  const [login, setLogin] = useState(stored ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  const back = to === 'own_key' && now === 'connect'
  const fresh =
    back && (!!secret || (answers ? !view?.sources.answers.stored : !stored || login !== stored))
  const leave = () => {
    clear()
    close()
  }
  async function change() {
    if (!view) return
    if (to === 'connect' && !live) return start()
    const choose = (source: 'connect' | 'own_key', revision: number) =>
      act({ action: 'source', area, source, revision })
    const switched = await choose(to === 'connect' ? 'connect' : 'own_key', view.sources[area].revision)
    if (!switched || switched.issue) return undefined
    const kind = answers ? 'openrouter' : 'dataforseo'
    const problem = fresh
      ? await ownAccount(data.identity.session, kind, login, secret).catch((error: unknown) => {
          const reason = refusedKey(error)
          return reason ? problemStates[reason] : errorLabel(error)
        })
      : undefined
    // Also after a lost answer: nobody confirmed the own account.
    if (problem) {
      if (live) await choose('connect', switched.view.sources[area].revision)
      setFailed(live ? 'cnOwnRefused' : problem)
      return undefined
    }
    return leave()
  }
  function submit() {
    setBusy(true)
    setFailed(undefined)
    change()
      .catch((error: unknown) => setFailed(errorLabel(error)))
      .finally(() => setBusy(false))
  }
  return (
    <ConnectDialog
      title={t(answers ? 'cnAnswersFor' : 'cnSourceFor')}
      close={leave}
      busy={busy}
      error={failed ?? issue}
      save={submit}
      foot={
        <>
          <Button disabled={busy} onClick={leave}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={busy || to === now || (fresh && ((!answers && !login.trim()) || !secret))}
          >
            {t(
              to === 'connect'
                ? live
                  ? 'cnSwitch'
                  : 'cnToFoundry'
                : fresh
                  ? 'cnSwitchTest'
                  : 'cnSwitch',
            )}
          </Button>
        </>
      }
    >
      <div className="cn-cards">
        <ChoiceCard
          name="source"
          icon="wallet"
          title={t('cnFoundry')}
          description={t('cnFoundryText')}
          checked={to === 'connect'}
          change={() => setTo('connect')}
        />
        <ChoiceCard
          name="source"
          icon="plug"
          title={t('cnOwn')}
          description={t(answers ? 'cnAnswersOwnText' : 'cnOwnText')}
          checked={to === 'own_key'}
          change={() => setTo('own_key')}
        />
      </div>
      {back && answers && (
        <div className="linked-pair">
          <LinkedField link={<ProviderLink t={t} to={providerLinks.openrouter} page="key" />}>
            <Field
              type="password"
              name="provider-secret"
              label={t('cnAnswersKey')}
              maxLength={4096}
              autoComplete="new-password"
              {...(view?.sources.answers.stored
                ? { placeholder: t('prvKeepSecret'), optional: true }
                : {})}
              value={secret}
              change={setSecret}
            />
          </LinkedField>
          <ProviderLink t={t} to={providerLinks.openrouter} page="credits" />
        </div>
      )}
      {back && !answers && (
        <div className="linked-pair">
          <div className="cn-pair">
            <Field
              type="text"
              label={t('prvLogin')}
              maxLength={320}
              autoComplete="off"
              value={login}
              change={setLogin}
            />
            <Field
              type="password"
              name="provider-secret"
              label={t('prvPassword')}
              maxLength={4096}
              autoComplete="new-password"
              {...(stored && login === stored
                ? { placeholder: t('prvKeepSecret'), optional: true }
                : {})}
              value={secret}
              change={setSecret}
            />
          </div>
          <ProviderLink t={t} to={providerLinks.dataforseo} page="access" />
        </div>
      )}
      {to !== now && (
        <p className="sub">
          {t('cnSwitchText')}
          {to === 'connect' && !answers && ` ${t('cnSwitchChecks')}`}
        </p>
      )}
    </ConnectDialog>
  )
}
