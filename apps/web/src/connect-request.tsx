import './admin.css'
import './connect.css'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Brand, Button, Field, Icon, Loading, Panel, Select, State } from '@crawlfoundry/ui'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import type { PairOutcome, PairRequest } from '@crawlfoundry/contracts/connect-link'
import { api, errorLabel } from './api.ts'
import { connectCloudApi } from './connect-api.ts'
import { limitText, parseCents } from './connect-parts.tsx'
import { displayDate, type Shell } from './context.ts'
import type { Feed } from './live.ts'
import { Appearance } from './appearance.tsx'
import type { Label } from './messages.ts'
import { installationUrl } from './connect-return.tsx'

const refusals = {
  same: 'cnAskDecided',
  decided: 'cnAskDecided',
  expired: 'cnAskGone',
  linked: 'cnAskLinked',
  invalid: 'cnIssue_invalid',
  conflict: 'cnIssue_conflict',
} as const satisfies Record<Exclude<PairOutcome['state'], 'approved' | 'denied'>, Label>

const hostOf = (origin: string) => new URL(origin).host

// The payer confirms one installation at Crawl Foundry. Its address stands first,
// because it is the only thing that gives away a request somebody else started.
export function ConnectRequestPage({
  id,
  shell,
  feed,
  data,
}: {
  id: string
  shell: Shell
  feed: Feed
  data: Dashboard
}) {
  const { t } = shell
  const cloud = connectCloudApi(data.identity.session)
  const query = useQuery({
    queryKey: ['connect-request', data.identity.session, id],
    queryFn: ({ signal }) => cloud.request(id, signal),
    retry: false,
    gcTime: 0,
  })
  const [done, setDone] = useState<'approved' | 'denied'>()
  const request = query.data
  const state = done ?? request?.state
  // Ask the server once at the deadline. Client clock drift must not decide a request.
  const { refetch } = query
  const deadline = state === 'open' ? request?.expiresAt : undefined
  useEffect(() => {
    if (!deadline) return
    const timer = window.setTimeout(
      () => {
        refetch().catch(() => undefined)
      },
      Math.max(1000, deadline - Date.now() + 250),
    )
    return () => window.clearTimeout(timer)
  }, [deadline, refetch])
  return (
    <main className="entry cn-entry-page" id="main" tabIndex={-1}>
      <div className="entry-controls">
        <Appearance {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand />
        <Panel className="login">
          {query.isPending ? (
            <Loading label={t('loading')} />
          ) : !request ? (
            <State kind="error" title={t(errorLabel(query.error))} />
          ) : state === 'approved' ? (
            <State
              kind="success"
              title={t('cnAskDone')}
              description={t('cnAskDoneText', { host: hostOf(request.origin) })}
              action={<Back request={request} data={data} label={t('cnAskBack')} />}
            />
          ) : state === 'denied' ? (
            <State
              icon="offline"
              title={t('cnAskDenied')}
              description={t('cnAskDeniedText', { host: hostOf(request.origin) })}
              action={<Back request={request} data={data} label={t('cnAskBack')} />}
            />
          ) : state === 'expired' ? (
            <State
              icon="clock"
              title={t('cnAskGone')}
              description={t('cnAskGoneText', { host: hostOf(request.origin) })}
              action={<Back request={request} data={data} label={t('cnAskBack')} />}
            />
          ) : (
            <Decide request={request} shell={shell} data={data} done={setDone} />
          )}
        </Panel>
        <p className="sub cn-who">
          {t('cnSignedIn', { name: data.identity.name })}
          <Button
            variant="link"
            onClick={() => {
              // The address stays, so the next sign-in returns to this request.
              api.logout(data.identity.session).then(feed.restart).catch(feed.fail)
            }}
          >
            {t('cnSwitchAccount')}
          </Button>
        </p>
      </div>
    </main>
  )
}

// The server accepted this address as the origin of the request.
function Back({ request, data, label }: { request: PairRequest; data: Dashboard; label: string }) {
  return (
    <Button variant="primary" href={installationUrl(request.origin, data)}>
      {label}
    </Button>
  )
}

function Decide({
  request,
  shell: { t, locale },
  data,
  done,
}: {
  request: PairRequest
  shell: Shell
  data: Dashboard
  done: (state: 'approved' | 'denied') => void
}) {
  const teams = (data.directory?.organizations ?? []).filter((o) => o.role === 'owner')
  const [org, setOrg] = useState(
    (teams.find((o) => o.organizationId === request.renews) ?? teams[0])?.organizationId ?? '',
  )
  const [text, setText] = useState('100')
  const [edit, setEdit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  // Somebody was faster or the time is up. Nothing is left to decide here.
  const [over, setOver] = useState<Label>()
  const team = teams.find((o) => o.organizationId === org)
  const monthlyLimit = parseCents(text)
  const host = hostOf(request.origin)
  function decide(approve: boolean) {
    if (!team || busy) return
    setBusy(true)
    setFailed(undefined)
    connectCloudApi(data.identity.session)
      .decide(
        team.organizationId,
        request.id,
        approve ? { approve, label: host.slice(0, 120), monthlyLimit, dailyLimit: null } : { approve },
      )
      .then(({ state }) => {
        if (state === 'approved' || state === 'denied') done(state)
        else if (state === 'same' || state === 'decided' || state === 'expired') setOver(refusals[state])
        else setFailed(refusals[state])
      })
      .catch((error: unknown) => setFailed(errorLabel(error)))
      .finally(() => setBusy(false))
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (monthlyLimit) decide(true)
      }}
    >
      <h1>{t('cnAsk')}</h1>
      <div className="cn-host">
        <span className="tile neutral">
          <Icon name="monitor" />
        </span>
        <span className="cell-label">
          <strong>{host}</strong>
          <span className="sub">{t('cnAskSub')}</span>
        </span>
      </div>
      <ul className="cn-list">
        <li>
          <Icon name="check" />
          <span>{t('cnAskBuys')}</span>
        </li>
        <li>
          <Icon name="check" />
          <span>{t('cnAskUntil')}</span>
        </li>
        <li>
          <Icon name="shield" />
          <span>{t('cnAskPrivate')}</span>
        </li>
      </ul>
      {over ? (
        <>
          <p role="alert">{t(over)}</p>
          {over === 'cnAskGone' && <p>{t('cnAskGoneText', { host })}</p>}
          <Back request={request} data={data} label={t('cnAskBack')} />
        </>
      ) : !team ? (
        <p role="alert">{t('cnAskNoOwner')}</p>
      ) : (
        <>
          {edit ? (
            <>
              <div className="field">
                <span>{t('cnPaidFrom')}</span>
                <Select
                  label={t('cnPaidFrom')}
                  value={org}
                  change={setOrg}
                  options={teams.map((o) => ({ value: o.organizationId, label: o.name }))}
                />
              </div>
              <Field
                type="text"
                label={t('cnLimitField')}
                maxLength={12}
                value={text}
                change={setText}
              />
            </>
          ) : (
            <ul className="ad-rows ad-framed">
              <li>
                <span className="cell-label">
                  <strong>{t('cnPays', { name: team.name })}</strong>
                  <span className="sub">
                    {t('cnMostMonth', { limit: limitText(monthlyLimit, locale) })}
                  </span>
                </span>
                <span className="ad-end">
                  <Button onClick={() => setEdit(true)}>{t('cnChange')}</Button>
                </span>
              </li>
            </ul>
          )}
          {request.renews && (
            <p>
              {t('cnReconnectTracking')} {t('cnTrackingCleanup')}
            </p>
          )}
          <p className="sub">
            {t('cnAskWarn')} {t('cnAskDeadline', { time: displayDate(request.expiresAt, locale) })}
          </p>
          {failed && <p role="alert">{t(failed)}</p>}
          <Button variant="primary" type="submit" disabled={busy || !monthlyLimit}>
            {t('cnAskConnect')}
          </Button>
          <Button disabled={busy} onClick={() => decide(false)}>
            {t('cancel')}
          </Button>
        </>
      )}
    </form>
  )
}
