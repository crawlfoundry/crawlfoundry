import './closure.css'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { OwnClosures } from '@crawlfoundry/contracts/closure'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { ActionMenu, Brand, Button, Field, Loading, Notice, Panel, Select } from '@crawlfoundry/ui'
import { api, errorLabel } from './api.ts'
import { announce, closureApi, day, issueLabel, period } from './closure-api.ts'
import { ClosureFrame, Facts, PurgeDialog, RestoreDialog, Typed, type Back } from './closure-dialogs.tsx'
import { sameText } from './closure-rows.ts'
import { useSessionPage, type Shell } from './context.ts'
import type { Feed } from './live.ts'
import { EntryLanguage } from './appearance.tsx'
import { Login } from './login.tsx'
import type { EntryPlace, EntryProps } from './signup.tsx'
import type { Label } from './messages.ts'
import { Paged } from './paged.tsx'
import { orgApi } from './organization-api.ts'

const accountIssues = { operator: 'arcOperator', owner: 'arcStillOwner' } as const
const gone = 'delete'

// What happens to an organization this person owns: another member, or deletion.
function Owned({
  org,
  plan,
  change,
}: {
  org: Organization
  plan: string
  change: (plan: string) => void
}) {
  const { t, data } = useSessionPage()
  const query = useQuery({
    queryKey: ['closure-team', org.organizationId, org.accessRevision, org.revision],
    queryFn: ({ signal }) => orgApi(data.identity.session, org).team(signal),
    retry: false,
    gcTime: 0,
  })
  const others = query.data?.members.filter((member) => member.id !== data.identity.subject) ?? []
  return (
    <section className="closure-list">
      <h3>{t('arcSoleOwner', { name: org.name })}</h3>
      <Select
        label={t('arcOwnerPlan', { name: org.name })}
        value={plan}
        change={change}
        options={[
          { value: '', label: t('arcChoose') },
          ...others.map((member) => ({
            value: member.id,
            label: t('arcHandTo', { name: member.name }),
          })),
          { value: gone, label: t('arcDeleteToo') },
        ]}
      />
      {plan && <p>{t(plan === gone ? 'arcDeleteTooText' : 'arcHandText')}</p>}
    </section>
  )
}

function AccountDialog({ email, close }: { email: string; close: () => void }) {
  const { t, data, locale, feed, generation } = useSessionPage()
  const { session } = data.identity
  const [word, setWord] = useState('')
  const [password, setPassword] = useState('')
  const [plans, setPlans] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [now] = useState(Date.now)
  const own = useQuery({
    queryKey: ['own-closures', generation],
    queryFn: ({ signal }) => closureApi.own(signal),
    retry: false,
    gcTime: 0,
  })
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])
  const organizations = data.directory?.organizations ?? []
  const owned = organizations.filter((o) => o.role === 'owner')
  const others = organizations.filter((o) => o.role !== 'owner')
  // The server checks address and password first. Only then an organization changes.
  async function remove() {
    const command = { action: 'delete', confirm: word, password } as const
    let settled: string | undefined
    try {
      let result = await closureApi.account(session, command)
      if (!result.ok && result.issue === 'owner') {
        for (const org of owned) {
          const plan = plans[org.organizationId]
          if (!plan || !result.organizations?.includes(org.organizationId)) continue
          if (plan === gone) {
            const closed = await feed.own(() =>
              closureApi.change(session, org, {
                action: 'delete',
                kind: 'organization',
                target: org.organizationId,
                confirm: org.name,
                password,
              }),
            )
            if (!closed.ok) return t(issueLabel(closed.issue))
          } else
            await feed.own(() =>
              orgApi(session, org).change({
                action: 'transferOwner',
                userId: plan,
                confirmed: true,
              }),
            )
          settled = org.name
        }
        result = await closureApi.account(session, command)
      }
      if (result.ok) {
        feed.restart()
        return undefined
      }
      const { issue } = result
      if (settled) return t('arcAccountPart', { name: settled })
      return t(issue === 'operator' || issue === 'owner' ? accountIssues[issue] : issueLabel(issue))
    } catch (error) {
      return settled ? t('arcAccountPart', { name: settled }) : t(errorLabel(error))
    }
  }
  function submit() {
    setBusy(true)
    setProblem(undefined)
    remove()
      .then((text) => {
        if (!text) return
        // A handed over organization loads the page again and closes this dialog.
        if (shown.current) {
          setProblem(text)
          setBusy(false)
        } else announce({ text })
        feed.refresh()
      })
      .catch(feed.fail)
  }
  return (
    <ClosureFrame
      title={t('arcAccountAsk')}
      label={t('arcAccountButton')}
      danger
      busy={busy}
      blocked={!sameText(word, email) || !password || owned.some((org) => !plans[org.organizationId])}
      problem={problem}
      close={close}
      submit={submit}
      typed={
        <>
          <Typed text={t('arcTypeEmail', { name: email })} value={word} change={setWord} />
          <Field
            label={t('arcOwnPassword')}
            type="password"
            autoComplete="current-password"
            value={password}
            change={setPassword}
          />
        </>
      }
    >
      <p>
        {t(own.data?.canPurge ? 'arcAccountIntro' : 'arcAccountKept', {
          date: day(now + period, locale),
        })}
      </p>
      {owned.length > 0 && (
        <Paged items={owned}>
          {(shown) => (
            <div className="stack compact">
              {shown.map((org) => (
                <Owned
                  key={org.organizationId}
                  org={org}
                  plan={plans[org.organizationId] ?? ''}
                  change={(plan) => setPlans({ ...plans, [org.organizationId]: plan })}
                />
              ))}
            </div>
          )}
        </Paged>
      )}
      <Facts
        title={t(owned.length ? 'arcAlso' : 'arcLost')}
        rows={
          others.length
            ? [
                ...others.map((org): [string, string] => [org.name, t('arcMembership')]),
                [t('arcOwnWork'), t('arcOwnWorkText')],
              ]
            : []
        }
      />
    </ClosureFrame>
  )
}

export function AccountClosureCard({ email }: { email: string }) {
  const { t, data, demo } = useSessionPage()
  const [open, setOpen] = useState(false)
  const operator = !!data.directory?.operator
  if (demo) return null
  return (
    <Panel title={t('arcAccount')}>
      <div className="setting-item closure-row">
        <span className="sub">{t(operator ? 'arcOperator' : 'arcAccountText')}</span>
        {!operator && (
          <Button className="closure-danger" icon="trash" onClick={() => setOpen(true)}>
            {t('arcAccountButton')}
          </Button>
        )}
      </div>
      {open && <AccountDialog email={email} close={() => setOpen(false)} />}
    </Panel>
  )
}

// Own organizations in the trash have no page. Their owner finds them on the dashboard
// without a website and beside the own account.
export function ClosedOrganizations() {
  const { t, locale, generation } = useSessionPage()
  const [open, setOpen] = useState<{ purge: boolean; id: string }>()
  const query = useQuery({
    queryKey: ['own-closures', generation],
    queryFn: ({ signal }) => closureApi.own(signal),
    retry: false,
    gcTime: 0,
  })
  const items = query.data?.organizations ?? []
  if (!items.length) return null
  const chosen = items.find((item) => item.id === open?.id)
  const team = chosen && { ...chosen, organizationId: chosen.id }
  const target: Back | undefined = chosen && {
    kind: 'organization',
    id: chosen.id,
    name: chosen.name,
    state: 'scheduled',
    dueAt: chosen.dueAt,
    sites: 0,
  }
  return (
    <Panel title={t('arcOrgTrash')}>
      {items.map((item) => (
        <div className="setting-item closure-row" key={item.id}>
          <div className="cell-label">
            <strong>{item.name}</strong>
            <span className="sub">
              {item.blocked
                ? t('arcWaits', { reason: item.blocked })
                : item.dueAt
                  ? t('arcOrgDue', { date: day(item.dueAt, locale) })
                  : t('arcHitKept')}
            </span>
          </div>
          <span className="closure-actions">
            <Button onClick={() => setOpen({ purge: false, id: item.id })}>{t('arcRestore')}</Button>
            {query.data?.canPurge && (
              <ActionMenu
                label={t('arcActionsFor', { name: item.name })}
                items={[
                  {
                    id: 'purge',
                    label: t('arcErase'),
                    icon: 'trash',
                    danger: true,
                    act: () => setOpen({ purge: true, id: item.id }),
                  },
                ]}
              />
            )}
          </span>
        </div>
      ))}
      {team &&
        target &&
        (open?.purge ? (
          <PurgeDialog org={team} target={target} close={() => setOpen(undefined)} />
        ) : (
          <RestoreDialog org={team} target={target} close={() => setOpen(undefined)} />
        ))}
    </Panel>
  )
}

// The only page of a person whose account waits for its deletion.
function ClosingAccount({
  shell,
  own,
  feed,
  leave,
}: {
  shell: Shell
  own: OwnClosures
  feed: Feed
  leave: () => void
}) {
  const { t, locale } = shell
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  function run(step: () => Promise<unknown>, after: () => void) {
    setBusy(true)
    setError(undefined)
    step()
      .then(after)
      .catch((problem: unknown) => {
        setError(errorLabel(problem))
        setBusy(false)
      })
  }
  return (
    <div className="entry">
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <main className="entry-wrap">
        <Brand />
        <Panel className="login">
          <div className="stack">
            <h1>
              {own.accountDueAt
                ? t('arcClosing', { date: day(own.accountDueAt, locale) })
                : t('arcClosed')}
            </h1>
            <p>{t('arcClosingText', { name: own.name })}</p>
            {error && <Notice alert tone="red" title={t(error)} />}
            <div className="actions">
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  run(() => closureApi.account(own.session, { action: 'restore' }), feed.restart)
                }
              >
                {t('arcKeep')}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => run(() => api.logout(own.session), leave)}
              >
                {t('signOut')}
              </Button>
            </div>
          </div>
        </Panel>
      </main>
    </div>
  )
}

const entered = 'cf.entered'
// The sign-in. The server refuses the dashboard to an account in its period exactly like
// to nobody. So only after a sign-in in this tab the page asks whether that is the reason.
function expiredSession(feed: Feed) {
  const state = feed.getSnapshot()
  return state.phase === 'login' && state.error !== undefined
}

export function SignIn({
  shell,
  feed,
  place,
  go,
  entered: arrived,
}: {
  shell: Shell
  feed: Feed
  place: EntryPlace
  go: EntryProps['go']
  entered: EntryProps['success']
}) {
  const [asks, ask] = useState(() => sessionStorage.getItem(entered) !== null)
  const { data, isLoading } = useQuery({
    queryKey: ['own-closures', 'sign-in'],
    queryFn: ({ signal }) => closureApi.own(signal),
    enabled: asks,
    retry: false,
    gcTime: 0,
  })
  const leave = () => {
    sessionStorage.removeItem(entered)
    ask(false)
  }
  if (isLoading)
    return (
      <div className="entry">
        <Loading label={shell.t('loading')} />
      </div>
    )
  if (data?.accountClosed) return <ClosingAccount shell={shell} own={data} feed={feed} leave={leave} />
  return (
    <Login
      expired={expiredSession(feed)}
      shell={shell}
      place={place}
      go={go}
      success={(next) => {
        sessionStorage.setItem(entered, '1')
        arrived(next)
        feed.restart()
      }}
    />
  )
}
