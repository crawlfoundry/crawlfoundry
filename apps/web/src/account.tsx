import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AccountChange, type AccountState } from '@crawlfoundry/contracts/account'
import { Button, Check, Dialog, Field, Icon, Loading, Notice, Panel, Popover } from '@crawlfoundry/ui'
import { AccountClosureCard, ClosedOrganizations } from './account-closure.tsx'
import { OwnAi } from './ai-account.tsx'
import { SessionList, sessionsKey } from './account-sessions.tsx'
import { api, errorLabel, RequestError } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { CodeField } from './entry.tsx'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { accountKey } from './purchase-preference.ts'
import { FactorSetting } from './factor-setup.tsx'
import { SettingDialog } from './site-settings-form.tsx'
import { SettingsFrame } from './site-settings-frame.tsx'

type Action = AccountChange['action']
type Feedback = { action: Action; error: boolean; message: Label; retryAt?: number }
const saved = {
  profile: 'acSaved',
  revoke: 'acRevoked',
  password: 'acChanged',
  appearance: 'acBalanceSaved',
  purchases: 'acBalanceSaved',
  endSession: 'acSessionEnded',
  email: 'acEmailSent',
  confirmEmail: 'emDone',
  cancelEmail: 'acEmailCancelled',
  headerBalance: 'acBalanceSaved',
  aiDisplay: 'acBalanceSaved',
  alertMail: 'acBalanceSaved',
} as const
const failed = {
  code: 'acCodeWrong',
  current: 'acWrong',
  same: 'acSame',
  conflict: 'acConflict',
} as const

// Once per failure, so a closed reason stays closed.
const unfold = (alert: HTMLElement | null) =>
  alert?.querySelector<HTMLElement>('[popover]')?.showPopover()

function useChanges(reload: () => void) {
  const { t, data, feed, generation } = useSessionPage()
  const queries = useQueryClient()
  const [pending, setPending] = useState<Action>()
  const [feedback, setFeedback] = useState<Feedback>()
  const busy = pending !== undefined
  const words = ({ retryAt, message }: Feedback) =>
    retryAt ? t('suRetry', { time: new Date(retryAt).toLocaleString() }) : t(message)
  function notice(action: Action) {
    return (
      feedback?.action === action && <p role={feedback.error ? 'alert' : 'status'}>{words(feedback)}</p>
    )
  }
  // Beside a checkbox. Its place is always there, so nothing below moves. A reason opens over the page.
  function mark(action: Action) {
    return (
      <div className="account-mark">
        {feedback?.action !== action ? null : feedback.error ? (
          <div role="alert" ref={unfold}>
            <Popover
              label={t('acNotSaved')}
              face={
                <>
                  <Icon name="warning" />
                  <span>{t('acNotSaved')}</span>
                </>
              }
            >
              <p className="account-why">{words(feedback)}</p>
            </Popover>
          </div>
        ) : (
          <div role="status">
            <Icon name="check" />
            <span>{t(feedback.message)}</span>
          </div>
        )}
      </div>
    )
  }
  function save(change: AccountChange, done?: () => void) {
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
              action === 'purchases'
                ? 'acChoiceConflict'
                : action === 'email' && result.issue === 'same'
                  ? 'acEmailSame'
                  : failed[result.issue],
          })
          if (result.issue === 'conflict' || result.issue === 'code') reload()
          return
        }
        const queryKey = accountKey(data.identity.session, generation)
        await queries.cancelQueries({ queryKey, exact: true })
        if (feed.getSnapshot().generation !== generation) return
        // A newly reopened page may still be waiting for its first read.
        if (queries.getQueryState(queryKey)) queries.setQueryData(queryKey, result.account)
        if (['profile', 'headerBalance', 'aiDisplay', 'confirmEmail'].includes(action)) feed.refresh()
        // The list of sessions reads its own answer.
        if (action === 'endSession' || action === 'revoke' || action === 'password')
          await queries.invalidateQueries({ queryKey: sessionsKey(data.identity.session, generation) })
        setFeedback({
          action,
          error: false,
          message: saved[action],
        })
        done?.()
      })
      .catch((error: unknown) => {
        if (feed.getSnapshot().generation !== generation) return
        if (
          error instanceof RequestError &&
          (error.code === 'unauthorized' || error.code === 'forbidden')
        )
          feed.fail(error)
        else
          setFeedback({
            action,
            error: true,
            message: errorLabel(error),
            ...(error instanceof RequestError && error.code === 'rate_limited' && error.retryAfter
              ? { retryAt: Date.now() + error.retryAfter * 1000 }
              : {}),
          })
      })
      .finally(() => setPending(undefined))
  }
  return { pending, busy, notice, mark, save, setFeedback }
}
type Changes = ReturnType<typeof useChanges>
type SectionProps = { state: AccountState; changes: Changes }

function Choice({
  label,
  hint,
  checked,
  changes,
  action,
  change,
}: {
  label: string
  hint: string
  checked: boolean
  changes: Changes
  action: Action
  change: (value: boolean) => AccountChange
}) {
  return (
    <div className="setting-item account-choice">
      <div>
        {label}
        <div className="sub">{hint}</div>
      </div>
      {changes.mark(action)}
      <Check
        label={label}
        hiddenLabel
        checked={checked}
        disabled={changes.busy}
        change={(value) => changes.save(change(value))}
      />
    </div>
  )
}

// Language, light and dark are in the menu of the person (account-menu.tsx).
function Choices({ state, changes }: SectionProps) {
  const { t, locale } = useSessionPage()
  const { purchases } = state
  const limit = euro(purchases.limitCents, locale)
  return (
    <Panel title={t('acChoices')}>
      {/* The choice belongs to the person, so every device shows the header the same way. */}
      <Choice
        label={t('acBalance')}
        hint={t('acBalanceHint')}
        checked={!state.balanceHidden}
        changes={changes}
        action="headerBalance"
        change={(visible) => ({ action: 'headerBalance', visible })}
      />
      {/* Everything an AI writes or does. The organization has switches of its own. */}
      <Choice
        label={t('acAi')}
        hint={t('acAiHint')}
        checked={!state.aiHidden}
        changes={changes}
        action="aiDisplay"
        change={(visible) => ({ action: 'aiDisplay', visible })}
      />
      {/* Small market data purchases below the limit skip the confirmation dialog. */}
      <Choice
        label={t('kdQuietPurchases')}
        hint={t('kdQuietPurchasesHint', { limit }) + ' ' + t('ppRecheckNote')}
        checked={purchases.quiet}
        changes={changes}
        action="purchases"
        change={(quiet) => ({
          action: 'purchases',
          purchases: { ...purchases, quiet },
          expected: purchases,
        })}
      />
      {/* Only the e-mail stops. The alert itself stays in the app for everyone. */}
      <Choice
        label={t('acAlerts')}
        hint={t('acAlertsHint')}
        checked={!state.alertsOff}
        changes={changes}
        action="alertMail"
        change={(enabled) => ({ action: 'alertMail', enabled })}
      />
    </Panel>
  )
}

function EmailAddress({ state, changes }: SectionProps) {
  const { t, locale, data, go } = useSessionPage()
  const { busy, notice, save, setFeedback } = changes
  const [draft, setDraft] = useState<{ email: string; current: string }>()
  const [code, setCode] = useState('')
  const waiting = state.pendingEmail
  const change = AccountChange.safeParse({ action: 'email', ...draft })
  const edit = (value?: typeof draft) => {
    setDraft(value)
    setFeedback(undefined)
  }
  return (
    <div className="setting-item account-email">
      <div>
        {t('email')}
        <div className="sub" aria-live="polite">
          {!state.mail && !waiting
            ? t('acEmailNoMail')
            : waiting
              ? t(waiting.code === false ? 'acOtherSession' : 'acEmailPending', {
                  email: waiting.email,
                  time: displayDate(waiting.expiresAt, locale),
                })
              : t('acEmailHint')}
        </div>
        {!draft && (notice('email') || notice('cancelEmail') || notice('confirmEmail'))}
        {waiting?.code && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (code.length !== 6 || busy) return
              save({ action: 'confirmEmail', code })
              setCode('')
            }}
          >
            <CodeField label={t('suCode')} value={code} change={setCode} />
            <Button type="submit" disabled={busy || code.length !== 6}>
              {t('emConfirm')}
            </Button>
          </form>
        )}
      </div>
      {!state.mail && !waiting ? (
        data.directory?.operator && (
          <Button onClick={() => go('/betreiber', { s: 'providers' })}>{t('acEmailSetup')}</Button>
        )
      ) : waiting ? (
        <Button disabled={busy} onClick={() => save({ action: 'cancelEmail' }, () => setCode(''))}>
          {t('acEmailWithdraw')}
        </Button>
      ) : (
        <Button icon="edit" disabled={busy} onClick={() => edit({ email: '', current: '' })}>
          {t('acEmailChange')}
        </Button>
      )}
      {draft && (
        <SettingDialog
          title={t('acEmailChange')}
          label={t('acEmailSend')}
          close={() => edit()}
          save={() => {
            if (change.success) save(change.data, () => setDraft(undefined))
          }}
          busy={busy}
          blocked={!change.success}
          notice={notice('email')}
        >
          <p>{t('acEmailHelp')}</p>
          <Field
            label={t('acEmailNew')}
            type="email"
            name="email"
            autoComplete="email"
            maxLength={254}
            value={draft.email}
            change={(email) => edit({ ...draft, email })}
          />
          <Field
            label={t('acCurrent')}
            type="password"
            autoComplete="current-password"
            maxLength={128}
            value={draft.current}
            change={(current) => edit({ ...draft, current })}
          />
        </SettingDialog>
      )}
    </div>
  )
}

function Profile({ state, changes }: SectionProps) {
  const { t } = useSessionPage()
  const { busy, notice, save, setFeedback } = changes
  const [name, setName] = useState<string>()
  const editing = name !== undefined
  const profile = AccountChange.safeParse({ action: 'profile', name })
  const edit = (value?: string) => {
    setName(value)
    setFeedback(undefined)
  }
  return (
    <>
      <Panel title={t('acProfile')}>
        <div className="setting-item">
          <div className="account-identity">
            <Icon name="user" />
            <div>
              <strong>{state.name}</strong>
              <span className="sub">{state.email}</span>
              {!editing && notice('profile')}
            </div>
          </div>
          <Button icon="edit" disabled={busy} onClick={() => edit(state.name)}>
            {t('ssEditName')}
          </Button>
        </div>
        {state.passwordEnabled && <EmailAddress state={state} changes={changes} />}
      </Panel>
      <Choices state={state} changes={changes} />
      {editing && (
        <SettingDialog
          title={t('ssEditName')}
          close={() => edit()}
          save={() => {
            if (profile.success) save(profile.data, () => setName(undefined))
          }}
          busy={busy}
          blocked={!profile.success || name.trim() === state.name}
          notice={notice('profile')}
        >
          <Field
            label={t('acName')}
            type="text"
            name="name"
            autoComplete="name"
            maxLength={150}
            value={name}
            change={edit}
          />
        </SettingDialog>
      )}
    </>
  )
}

function PasswordForm({ changes, close }: { changes: Changes; close: () => void }) {
  const { t } = useSessionPage()
  const { pending, busy, notice, save, setFeedback } = changes
  return (
    <form
      className="stack"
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
        save(result.data, close)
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
        {notice('password')}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" icon={pending === 'password' ? 'loading' : undefined}>
            {t('acPassword')}
          </Button>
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
  const { t } = useSessionPage()
  const { busy, pending, notice, save, setFeedback } = changes
  const [ending, setEnding] = useState<string>()
  const [confirm, setConfirm] = useState(false)
  const [password, setPassword] = useState(false)
  const togglePassword = (open: boolean) => {
    if (busy) return
    setFeedback(undefined)
    setPassword(open)
  }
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
        <SessionList
          busy={busy}
          pending={pending === 'endSession' ? ending : undefined}
          end={(id) => {
            setEnding(id)
            save({ action: 'endSession', id })
          }}
        />
        <div className="settings-fields">
          <p>{t('acSessionInfo')}</p>
          <div className="actions">
            <Button disabled={busy || !state.otherSessions} onClick={() => setConfirm(true)}>
              {t('acRevoke')}
            </Button>
            {notice('revoke')}
            {notice('endSession')}
          </div>
        </div>
      </Panel>
      <Panel title={t('ssPassword')}>
        <div className="setting-item">
          <div className="sub">
            {t(state.passwordEnabled ? 'ssPasswordHint' : 'acDisabled')}
            {!password && notice('password')}
          </div>
          {state.passwordEnabled && (
            <Button icon="edit" disabled={busy} onClick={() => togglePassword(true)}>
              {t('acPassword')}
            </Button>
          )}
        </div>
        {state.passwordEnabled && <FactorSetting />}
      </Panel>
      {password && (
        <Dialog title={t('acPassword')} close={() => togglePassword(false)} closeLabel={t('close')}>
          <PasswordForm changes={changes} close={() => setPassword(false)} />
        </Dialog>
      )}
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
  security,
  reload,
  checking,
}: {
  state: AccountState
  security: boolean
  reload: () => void
  checking: boolean
}) {
  const changes = useChanges(reload)
  return (
    <div className="stack account-panel">
      {security ? (
        <Security state={state} changes={changes} reload={reload} checking={checking} />
      ) : (
        <>
          <Profile state={state} changes={changes} />
          <OwnAi />
          <ClosedOrganizations />
          {state.passwordEnabled && <AccountClosureCard email={state.email} />}
        </>
      )}
    </div>
  )
}

export function Account() {
  const { t, data, generation, search } = useSessionPage()
  const { session } = data.identity
  const security = search.s === 'security'
  const status = useQuery({
    queryKey: accountKey(session, generation),
    queryFn: ({ signal }) => api.account(session, signal),
    retry: false,
    gcTime: 0,
    // The link is often confirmed in another tab.
    refetchOnWindowFocus: (query) => !!query.state.data?.pendingEmail,
  })
  const inactive =
    !data.directory?.organizations.length &&
    status.error instanceof RequestError &&
    status.error.code === 'forbidden'
  const queries = useQueryClient()
  const reload = () => {
    status.refetch().catch(() => undefined)
    queries.invalidateQueries({ queryKey: sessionsKey(session, generation) }).catch(() => undefined)
  }
  return (
    <SettingsFrame point={{ path: '/konto', section: security ? 'security' : 'account' }}>
      {inactive ? (
        <Notice icon="user" title={t('acInactive')} />
      ) : status.isError ? (
        <LoadProblem error={status.error} retry={reload} />
      ) : status.data ? (
        <PersonalSettings
          key={String(security)}
          state={status.data}
          security={security}
          reload={reload}
          checking={status.isFetching}
        />
      ) : (
        <Loading label={t('loading')} />
      )}
    </SettingsFrame>
  )
}
