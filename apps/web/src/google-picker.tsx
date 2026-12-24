import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, ChoiceCard, Dialog, Icon, Notice, type SymbolName, type Tone } from '@crawlfoundry/ui'
import type {
  AccountList,
  GoogleFound,
  GoogleMatch,
  GoogleProvider,
} from '@crawlfoundry/contracts/google'
import type { SourceFailure, SourceState } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { accountName, freeName, matchKey, preselected, usableMatches } from './google-match.ts'
import { SourceError, sourceName } from './source-info.tsx'

type Options = {
  provider: GoogleProvider
  close: () => void
  back?: () => void
  state?: SourceState
  complete?: (next: SourceState) => void
  // The answer of the Google consent (account ID, failed, cancelled). The overview
  // takes it from the address once and passes it on.
  consent?: string | undefined
}
// Every state fills the same block, so the dialog keeps its height while it searches.
function Stage({
  icon,
  tone = 'neutral',
  title,
  again,
  busy = false,
  children,
}: {
  icon: SymbolName
  tone?: Tone
  title: string
  again?: ReactNode
  busy?: boolean
  children?: ReactNode
}) {
  return (
    <div className="gp-stage" aria-busy={busy}>
      <span className={'tile ' + tone}>
        <Icon name={icon} />
      </span>
      <div className="gp-title" role="status">
        <strong>{title}</strong>
        {again}
      </div>
      {children}
    </div>
  )
}
function Setup({ data }: { data: AccountList }) {
  const { t } = usePage()
  if (!data.operator)
    return (
      <Stage icon="settings" title={t('gcSetup')}>
        <p className="sub">{t('gcOperator', { service: sourceName(t, data.provider) })}</p>
      </Stage>
    )
  return (
    <div className="stack compact">
      <h3>{t('gcSetup')}</h3>
      <p>
        {t('gcSteps', {
          api:
            data.provider === 'gsc'
              ? 'Google Search Console API'
              : 'Google Analytics Admin API & Google Analytics Data API',
        })}
      </p>
      <div className="stack compact">
        <strong>{t('gcCallback')}</strong>
        <code className="url-path">{data.callback}</code>
      </div>
      <p className="sub">{t('gcGrant')}</p>
    </div>
  )
}
function Searching({ provider }: { provider: GoogleProvider }) {
  const { t, site } = usePage()
  return (
    <Stage icon="loading" tone="blue" title={t('gcSearching', { domain: site.domain })} busy>
      <p className="sub">{t('gcSearchingIn', { service: sourceName(t, provider) })}</p>
    </Stage>
  )
}
function Welcome({ data, title, next }: { data: AccountList; title: string; next?: string }) {
  const { t } = usePage()
  return (
    <Stage icon="user" tone="blue" title={title}>
      {next && <p>{next}</p>}
      <p className="sub">{t(data.provider === 'gsc' ? 'gcReadSearch' : 'gcReadAnalytics')}</p>
      <p className="sub">{t(data.testing ? 'gcTest' : 'gcWho')}</p>
    </Stage>
  )
}
const failureText: Record<SourceFailure, 'gcExpired' | 'gcDown' | 'gcQuota' | 'gcApi' | 'gcOdd'> = {
  access: 'gcExpired',
  unavailable: 'gcDown',
  quota: 'gcQuota',
  setup: 'gcApi',
  invalid: 'gcOdd',
  mismatch: 'gcOdd',
  empty: 'gcOdd',
}
// Signing in leaves the app. Google returns to this dialog, which then searches again.
function useSignIn(provider: GoogleProvider) {
  const { client, data, t } = usePage()
  const command = useCommand()
  const begin = (input: Parameters<typeof client.googleBegin>[0]) =>
    command.run(
      () => client.googleBegin(input),
      (result) => window.location.assign(result.url),
    )
  return {
    ...command,
    add: (accounts: AccountList['accounts']) =>
      begin({
        provider,
        label: freeName(t('gcOwnName', { name: data.identity.name }), accounts),
        shared: false,
      }),
    renew: (account: string) => begin({ provider, renew: account }),
  }
}
function Failures({
  found,
  first,
  pending,
  renew,
}: {
  found: GoogleFound
  // The account whose sign-in is the main step because nothing else was found.
  first: string | undefined
  pending: boolean
  renew: (account: string) => void
}) {
  const { t, locale } = usePage()
  if (!found.failures.length) return null
  return (
    <ul className="gp-failures">
      {found.failures.map(({ account: id, issue }) => {
        const account = found.accounts.find((row) => row.id === id)
        if (!account) return null
        const expired = issue === 'access'
        return (
          <li key={id}>
            <Icon name="warning" />
            <span>
              <strong>{accountName(account, found.accounts, locale)}</strong>
              <span className="sub">
                {t(expired && !account.own ? 'gcExpiredOther' : failureText[issue])}
              </span>
            </span>
            {expired && account.own && (
              <Button
                variant={id === first ? 'primary' : 'plain'}
                disabled={pending}
                onClick={() => renew(id)}
              >
                {t('gcRenewLogin')}
              </Button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
function useMatchText(found: GoogleFound) {
  const { t, locale } = usePage()
  return (match: GoogleMatch) => {
    const account = found.accounts.find((row) => row.id === match.account)
    const path = URL.parse(match.target)?.pathname ?? ''
    return {
      name:
        match.reach === 'domain'
          ? match.target.slice('sc-domain:'.length)
          : match.reach
            ? match.target
            : match.name,
      covers: match.reach
        ? t(
            (
              {
                domain: 'gcReachDomain',
                https: 'gcReachHttps',
                http: 'gcReachHttp',
                part: 'gcReachPart',
              } as const
            )[match.reach],
            { path },
          )
        : t('gcReachAnalytics', { id: match.target }),
      account: account ? accountName(account, found.accounts, locale) : '',
    }
  }
}
function Matches({
  found,
  matches,
  selected,
  disabled,
  again,
  choose,
}: {
  found: GoogleFound
  matches: GoogleMatch[]
  selected: GoogleMatch | undefined
  disabled: boolean
  again: ReactNode
  choose: (key: string) => void
}) {
  const { t, site } = usePage()
  const id = useId()
  const text = useMatchText(found)
  // A part of the website stays a choice. It is never announced as the match.
  const only = matches.length === 1 && matches[0]?.reach !== 'part' ? matches[0] : undefined
  if (only && only === selected) {
    const { name, covers, account } = text(only)
    return (
      <Stage icon="check" tone="teal" title={t('gcFound')}>
        <p>
          <strong>{name}</strong>
        </p>
        <p className="sub">{covers}</p>
        <p className="gp-account">
          <Icon name="user" />
          {account}
        </p>
      </Stage>
    )
  }
  const parts = matches.every((match) => match.reach === 'part')
  return (
    <fieldset className="gp-stage gp-choice" aria-labelledby={id} disabled={disabled}>
      <div className="gp-title">
        <strong id={id}>{t(parts ? 'gcOnlyParts' : 'gcChoose', { domain: site.domain })}</strong>
        {parts && again}
      </div>
      {matches.map((match) => {
        const { name, covers, account } = text(match)
        const key = matchKey(match)
        return (
          <ChoiceCard
            key={key}
            name="google-property"
            title={name}
            description={covers + ' · ' + account}
            checked={match === selected}
            change={() => choose(key)}
          />
        )
      })}
    </fieldset>
  )
}
function Finder({
  provider,
  close,
  back,
  state,
  complete,
  consent,
  lock,
}: Options & { state: SourceState; lock: (busy: boolean) => void }) {
  const { site, t, client, locale } = usePage()
  const [round, again] = useState(0)
  const fresh = useRef(false)
  const query = useSiteQuery(['google-find', provider, round], (signal) => {
    const input = { provider, fresh: fresh.current }
    fresh.current = false
    return client.googleFind(input, signal)
  })
  const login = useSignIn(provider)
  const { run, pending: connecting, problem, clear } = useCommand()
  const [choice, choose] = useState<string>()
  const [issue, fail] = useState<SourceFailure>()
  const pending = connecting || login.pending
  useEffect(() => lock(pending), [pending, lock])
  const source = state.source
  const target = source?.target
  function search() {
    fail(undefined)
    clear()
    fresh.current = true
    again((n) => n + 1)
  }
  function connect(match: GoogleMatch) {
    fail(undefined)
    const request = crypto.randomUUID()
    run(
      () =>
        client.sourceConnect({
          request,
          input: {
            login: { provider, account: match.account },
            target: match.target,
            ...(source ? { replace: source.id } : {}),
          },
        }),
      (result) => {
        if (result.ok) complete?.(result.state)
        else fail(result.issue)
      },
    )
  }
  function read() {
    if (source)
      run(
        () => client.sourceRefresh({ feature: state.feature, id: source.id, automatic: false }),
        (result) => complete?.(result),
      )
  }
  function footer(main?: ReactNode, add?: ReactNode) {
    return (
      <div className="feature-row split gp-foot">
        <span className="feature-row">
          {back && (
            <Button disabled={pending} onClick={back}>
              {t('back')}
            </Button>
          )}
          {add}
        </span>
        {main ?? (
          <Button disabled={pending} onClick={close}>
            {t('close')}
          </Button>
        )}
      </div>
    )
  }
  if (query.isError)
    return (
      <>
        <div className="gp-stage">
          <LoadProblem query={query} />
        </div>
        {footer()}
      </>
    )
  const found = query.data
  if (!found)
    return (
      <>
        <Searching provider={provider} />
        {footer()}
      </>
    )
  if (!found.configured)
    return (
      <>
        <Setup data={found} />
        {footer()}
      </>
    )
  if (!found.accounts.length)
    return (
      <>
        <Welcome data={found} title={t('gcNoAccount')} next={t('gcThen', { domain: site.domain })} />
        {login.problem}
        {footer(
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'link'}
            disabled={pending}
            onClick={() => login.add(found.accounts)}
          >
            {t('gcSign')}
          </Button>,
        )}
      </>
    )
  const matches = usableMatches(found, target)
  const others = target ? matches.filter((match) => match.account !== found.current) : matches
  const selected =
    others.find((match) => matchKey(match) === choice) ?? preselected(found, target, consent)
  // The account in use reads this property. Only another account changes anything.
  const steady = !others.length ? matches[0] : undefined
  const renewed = !!steady && steady.account === consent
  const expired = matches.length
    ? undefined
    : found.failures.find(
        (row) => row.issue === 'access' && found.accounts.some((a) => a.id === row.account && a.own),
      )?.account
  const retry = !matches.length && !expired && found.failures.some((row) => row.issue !== 'access')
  const addition = (main: boolean) => (
    <Button
      variant={main ? 'primary' : 'link'}
      icon={main && login.pending ? 'loading' : 'plus'}
      disabled={pending}
      onClick={() => login.add(found.accounts)}
    >
      {t('gcNew')}
    </Button>
  )
  const reload = (
    <Button
      variant="ghost"
      className="icon-only"
      icon="refresh"
      disabled={pending}
      aria-label={t('gcAgain')}
      title={t('gcAgain')}
      onClick={search}
    />
  )
  function content(data: GoogleFound) {
    if (steady) {
      const account = data.accounts.find((row) => row.id === steady.account)
      return (
        <Stage icon="check" tone="teal" title={t(renewed ? 'gcRenewed' : 'gcSteady')}>
          <p>{steady.name}</p>
          <p className="gp-account">
            <Icon name="user" />
            {account && accountName(account, data.accounts, locale)}
          </p>
        </Stage>
      )
    }
    if (others.length)
      return (
        <Matches
          found={data}
          matches={others}
          selected={selected}
          disabled={pending}
          again={reload}
          choose={(key) => {
            fail(undefined)
            choose(key)
          }}
        />
      )
    const searched = data.accounts.filter(
      (account) => !data.failures.some((row) => row.account === account.id),
    )
    if (!searched.length)
      return (
        <Stage icon="warning" tone="amber" title={t('gcUnread')} again={!retry && reload}>
          <p className="sub">{t('gcUnreadHint', { domain: site.domain })}</p>
        </Stage>
      )
    const names = searched.slice(0, 3).map((account) => accountName(account, data.accounts, locale))
    const more = searched.length - names.length
    return (
      <Stage icon="search" title={t('gcNone')} again={reload}>
        <p>
          {target
            ? t('gcNoneTarget', { property: target })
            : t(data.failures.length ? 'gcNoneSome' : 'gcNoneAll', { domain: site.domain })}
        </p>
        {!data.failures.length && (
          <p className="sub">{t(provider === 'gsc' ? 'gcMissing' : 'gcMissingStream')}</p>
        )}
        <p className="gp-account">
          <Icon name="user" />
          {names.join(', ') + (more ? ' +' + more : '')}
        </p>
      </Stage>
    )
  }
  const whole = others.some((match) => match.reach !== 'part')
  function step() {
    if (steady) return renewed ? 'read' : 'add'
    if (selected || whole) return 'connect'
    if (expired) return 'renew'
    return retry ? 'retry' : 'add'
  }
  const next = step()
  const main = {
    add: addition(true),
    // The button stands beside the account that needs it.
    renew: undefined,
    retry: (
      <Button variant="primary" icon="refresh" disabled={pending} onClick={search}>
        {t('gcAgain')}
      </Button>
    ),
    connect: (
      <Button
        variant="primary"
        icon={connecting ? 'loading' : 'link'}
        disabled={pending || !selected}
        onClick={() => {
          if (selected) connect(selected)
        }}
      >
        {t('gcConfirm')}
      </Button>
    ),
    read: (
      <Button
        variant="primary"
        icon={connecting ? 'loading' : 'refresh'}
        disabled={pending}
        onClick={read}
      >
        {t('gcReadNow')}
      </Button>
    ),
  }[next]
  return (
    <>
      <div className="gp-body">
        {content(found)}
        <Failures found={found} first={expired} pending={pending} renew={login.renew} />
      </div>
      {issue && <SourceError issue={issue} />}
      {problem ?? login.problem}
      {footer(main, next !== 'add' && addition(false))}
    </>
  )
}
function AddAccount({
  provider,
  close,
  lock,
}: Pick<Options, 'provider' | 'close'> & { lock: (busy: boolean) => void }) {
  const { t, client } = usePage()
  const query = useSiteQuery(['google-accounts', provider], (signal) =>
    client.googleAccounts(provider, signal),
  )
  const login = useSignIn(provider)
  useEffect(() => lock(login.pending), [login.pending, lock])
  const data = query.data
  return (
    <>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !data ? (
        <Stage icon="loading" title={t('loading')} busy />
      ) : data.configured ? (
        <Welcome data={data} title={t('gcCreate')} />
      ) : (
        <Setup data={data} />
      )}
      {login.problem}
      <div className="feature-row split gp-foot">
        <Button disabled={login.pending} onClick={close}>
          {t('close')}
        </Button>
        {data?.configured && (
          <Button
            variant="primary"
            icon={login.pending ? 'loading' : 'link'}
            disabled={login.pending}
            onClick={() => login.add(data.accounts)}
          >
            {t('gcSign')}
          </Button>
        )}
      </div>
    </>
  )
}

export function GooglePicker(options: Options) {
  const { site, t } = usePage()
  const { provider, state, consent, close } = options
  const service = sourceName(t, provider)
  const [busy, lock] = useState(false)
  return (
    <Dialog
      title={state ? t('gcTitle', { service, domain: site.domain }) : t('gcAccounts') + ' · ' + service}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack source-flow gp-flow">
        {consent === 'failed' && <Notice tone="amber" icon="warning" title={t('gcFailure')} />}
        {consent === 'cancelled' && <Notice icon="offline" title={t('gcCancel')} />}
        {state ? (
          <Finder {...options} state={state} lock={lock} />
        ) : (
          <AddAccount provider={provider} close={close} lock={lock} />
        )}
      </div>
    </Dialog>
  )
}
