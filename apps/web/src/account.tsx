import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AccountChange, type AccountState } from '@crawlfoundry/contracts/account'
import { Button, Check, Dialog, Field, PageHeader, Icon, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { accountKey } from './purchase-preference.ts'

type Action = AccountChange['action']
type Feedback = { action: Action; error: boolean; message: Label }
const saved = {
  profile: 'acSaved',
  revoke: 'acRevoked',
  password: 'acChanged',
  appearance: 'acDefaultSaved',
  purchases: 'acSaved',
} as const
const failed = { current: 'acWrong', same: 'acSame', conflict: 'acConflict' } as const

function useChanges(reload: () => void) {
  const { t, data, feed, generation } = useSessionPage()
  const queries = useQueryClient()
  const [pending, setPending] = useState<Action>()
  const [feedback, setFeedback] = useState<Feedback>()
  const busy = pending !== undefined
  function notice(action: Action) {
    return (
      feedback?.action === action && (
        <p role={feedback.error ? 'alert' : 'status'}>{t(feedback.message)}</p>
      )
    )
  }
  function save(change: AccountChange) {
    if (busy) return
    const { action } = change
    setPending(action)
    setFeedback(undefined)
    api
      .changeAccount(data.identity.session, change)
      .then(async (result) => {
        if (feed.getSnapshot().generation !== generation) return
        if (!result.ok) {
          setFeedback({
            action,
            error: true,
            message:
              action === 'appearance' || action === 'purchases'
                ? 'acChoiceConflict'
                : failed[result.issue],
          })
          if (action === 'appearance') feed.refresh()
          if (result.issue === 'conflict') reload()
          return
        }
        const queryKey = accountKey(data.identity.session, generation)
        await queries.cancelQueries({ queryKey, exact: true })
        if (feed.getSnapshot().generation !== generation) return
        // A newly reopened page may still be waiting for its first read.
        if (queries.getQueryState(queryKey)) queries.setQueryData(queryKey, result.account)
        if (action === 'profile' || action === 'appearance') feed.refresh()
        setFeedback({
          action,
          error: false,
          message:
            action === 'appearance' && !result.account.appearance?.choice
              ? 'acDefaultRemoved'
              : saved[action],
        })
      })
      .catch((error: unknown) => {
        if (feed.getSnapshot().generation !== generation) return
        if (
          error instanceof RequestError &&
          (error.code === 'unauthorized' || error.code === 'forbidden')
        )
          feed.fail(error)
        else setFeedback({ action, error: true, message: errorLabel(error) })
      })
      .finally(() => setPending(undefined))
  }
  return { pending, busy, notice, save, setFeedback }
}
type Changes = ReturnType<typeof useChanges>
type SectionProps = { state: AccountState; changes: Changes }

// Small market data purchases below the limit skip the confirmation dialog.
function QuietPurchases({ state, changes }: SectionProps) {
  const { t, locale } = useSessionPage()
  const { purchases } = state
  return (
    <div className="setting-item">
      <span>
        {t('kdQuietPurchases')}
        <span className="sub">
          {t('kdQuietPurchasesHint', { limit: euro(purchases.limitCents, locale) })}
        </span>
        {changes.notice('purchases')}
      </span>
      <Check
        label={t('kdQuietPurchases')}
        hiddenLabel
        checked={purchases.quiet}
        disabled={changes.busy}
        change={(quiet) =>
          changes.save({ action: 'purchases', purchases: { ...purchases, quiet }, expected: purchases })
        }
      />
    </div>
  )
}

function AppearanceSettings({ state, changes }: SectionProps) {
  const { t, locale, dark, data, toggleLocale, toggleTheme } = useSessionPage()
  const { save, busy, notice, setFeedback } = changes
  const current = data.appearance?.choice
  const theme = dark ? 'dark' : 'light'
  const same = current?.locale === locale && current.theme === theme
  const expected = data.appearance?.version ?? null
  return (
    <Panel title={t('acAppearance')}>
      <div className="setting-item">
        <span>{t('acLanguage')}</span>
        <Button
          icon="language"
          disabled={busy}
          onClick={() => {
            setFeedback(undefined)
            toggleLocale()
          }}
        >
          {locale === 'de' ? 'English' : 'Deutsch'}
        </Button>
      </div>
      <div className="setting-item">
        <span>{t('display')}</span>
        <Button
          icon={dark ? 'sun' : 'moon'}
          disabled={busy}
          onClick={() => {
            setFeedback(undefined)
            toggleTheme()
          }}
        >
          {t(dark ? 'light' : 'dark')}
        </Button>
      </div>
      <QuietPurchases state={state} changes={changes} />
      <div className="settings-fields stack compact">
        <strong>{t('acDefaults')}</strong>
        <p className="sub">
          {current
            ? t('acRemoteChoice', {
                locale: current.locale === 'de' ? 'Deutsch' : 'English',
                theme: t(current.theme),
              })
            : t('acLocalChoice')}
        </p>
        <div className="feature-row">
          <Button
            icon="check"
            disabled={busy || same}
            onClick={() => save({ action: 'appearance', appearance: { locale, theme }, expected })}
          >
            {t(current ? 'acUpdateDefault' : 'acApplyDefault')}
          </Button>
          {current && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => save({ action: 'appearance', appearance: null, expected })}
            >
              {t('acDropDefault')}
            </Button>
          )}
        </div>
        {notice('appearance')}
      </div>
    </Panel>
  )
}

function Profile({ state, changes }: SectionProps) {
  const { t } = useSessionPage()
  const { pending, busy, notice, save, setFeedback } = changes
  const [name, setName] = useState<string>()
  const profile = AccountChange.safeParse({ action: 'profile', name })
  const dirty = name !== undefined && name.trim() !== state.name
  return (
    <>
      <Panel title={t('acProfile')}>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (dirty && profile.success) save(profile.data)
          }}
        >
          <fieldset className="settings-fields" disabled={busy}>
            <div className="account-identity">
              <Icon name="user" />
              <div>
                <span className="sub">{t('signedInAs')}</span>
                <strong>{state.email}</strong>
              </div>
            </div>
            <Field
              label={t('acName')}
              type="text"
              name="name"
              autoComplete="name"
              maxLength={150}
              value={name ?? state.name}
              change={(value) => {
                setName(value)
                setFeedback(undefined)
              }}
            />
            <div className="actions">
              <Button
                type="submit"
                variant={dirty ? 'primary' : 'plain'}
                disabled={!dirty || !profile.success}
                icon={pending === 'profile' ? 'loading' : undefined}
              >
                {t('save')}
              </Button>
              {notice('profile')}
            </div>
          </fieldset>
        </form>
      </Panel>
      <AppearanceSettings state={state} changes={changes} />
    </>
  )
}

function PasswordForm({ changes }: { changes: Changes }) {
  const { t } = useSessionPage()
  const { pending, busy, notice, save, setFeedback } = changes
  return (
    <form
      method="post"
      onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const fields = new FormData(form)
        const password = fields.get('password')
        if (password !== fields.get('repeat')) {
          setFeedback({ action: 'password', error: true, message: 'acMismatch' })
          return
        }
        const result = AccountChange.safeParse({
          action: 'password',
          current: fields.get('current'),
          password,
        })
        if (!result.success) {
          setFeedback({ action: 'password', error: true, message: 'invalid' })
          return
        }
        form.reset()
        save(result.data)
      }}
    >
      <fieldset className="settings-fields" disabled={busy} onInput={() => setFeedback(undefined)}>
        <p>{t('acPasswordHelp')}</p>
        <Field name="current" type="password" autoComplete="current-password" label={t('acCurrent')} />
        <Field
          name="password"
          type="password"
          autoComplete="new-password"
          label={t('acNew')}
          minLength={12}
        />
        <Field
          name="repeat"
          type="password"
          autoComplete="new-password"
          label={t('acRepeat')}
          minLength={12}
        />
        <div className="actions">
          <Button type="submit" variant="primary" icon={pending === 'password' ? 'loading' : undefined}>
            {t('acPassword')}
          </Button>
          {notice('password')}
        </div>
      </fieldset>
    </form>
  )
}

function Security({
  state,
  changes,
  checking,
  reload,
}: SectionProps & { checking: boolean; reload: () => void }) {
  const { t, locale } = useSessionPage()
  const { busy, notice, save } = changes
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      <Panel
        title={t('acSessions')}
        tools={
          <Button
            variant="ghost"
            icon={checking ? 'loading' : 'refresh'}
            disabled={busy || checking}
            onClick={reload}
          >
            {t('acCheck')}
          </Button>
        }
      >
        <dl className="facts">
          <dt>{t('acSince')}</dt>
          <dd>{displayDate(state.createdAt, locale)}</dd>
          <dt>{t('acUntil')}</dt>
          <dd>{displayDate(state.expiresAt, locale)}</dd>
          <dt>{t('acOthers')}</dt>
          <dd>{state.otherSessions}</dd>
        </dl>
        <div className="settings-fields">
          <p>{t('sessionInfo')}</p>
          <div className="actions">
            <Button disabled={busy || !state.otherSessions} onClick={() => setConfirm(true)}>
              {t('acRevoke')}
            </Button>
            {notice('revoke')}
          </div>
        </div>
      </Panel>
      <Panel title={t('acPassword')}>
        {state.passwordEnabled ? (
          <PasswordForm changes={changes} />
        ) : (
          <p className="settings-fields">{t('acDisabled')}</p>
        )}
      </Panel>
      {confirm && (
        <Dialog title={t('acRevoke')} close={() => setConfirm(false)} closeLabel={t('close')}>
          <div className="stack">
            <p>{t('acConfirm')}</p>
            <div className="actions end">
              <Button onClick={() => setConfirm(false)}>{t('cancel')}</Button>
              <Button
                onClick={() => {
                  setConfirm(false)
                  save({ action: 'revoke' })
                }}
              >
                {t('acRevoke')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

function PersonalSettings({
  state,
  reload,
  checking,
}: {
  state: AccountState
  reload: () => void
  checking: boolean
}) {
  const { t } = useSessionPage()
  const changes = useChanges(reload)
  const { busy, setFeedback } = changes
  const [security, setSecurity] = useState(false)
  function section(next: boolean) {
    if (next === security) return
    setFeedback(undefined)
    setSecurity(next)
  }
  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label={t('personalSettings')}>
        <Button
          variant="row"
          icon="user"
          disabled={busy}
          active={!security}
          aria-current={!security ? 'page' : undefined}
          onClick={() => section(false)}
        >
          {t('acProfile')}
        </Button>
        <Button
          variant="row"
          icon="shield"
          disabled={busy}
          active={security}
          aria-current={security ? 'page' : undefined}
          onClick={() => section(true)}
        >
          {t('acSecurity')}
        </Button>
      </nav>
      <div className="stack account-panel">
        {!security ? (
          <Profile key={state.name} state={state} changes={changes} />
        ) : (
          <Security state={state} changes={changes} reload={reload} checking={checking} />
        )}
      </div>
    </div>
  )
}

export function Account() {
  const { t, data, feed, generation } = useSessionPage()
  const { session } = data.identity
  const status = useQuery({
    queryKey: accountKey(session, generation),
    queryFn: ({ signal }) => api.account(session, signal),
    retry: false,
    gcTime: 0,
  })
  const inactive =
    !data.directory?.organizations.length &&
    status.error instanceof RequestError &&
    status.error.code === 'forbidden'
  const reload = () => {
    status.refetch().catch(() => undefined)
  }
  return (
    <div className="stack">
      <PageHeader
        title={t('account')}
        actions={
          <Button
            icon="logout"
            onClick={() => {
              api.logout(session).then(feed.restart).catch(feed.fail)
            }}
          >
            {t('signOut')}
          </Button>
        }
      />
      {inactive ? (
        <Notice icon="user" title={t('acInactive')} />
      ) : status.isError ? (
        <LoadProblem error={status.error} retry={reload} />
      ) : status.data ? (
        <PersonalSettings state={status.data} reload={reload} checking={status.isFetching} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </div>
  )
}
