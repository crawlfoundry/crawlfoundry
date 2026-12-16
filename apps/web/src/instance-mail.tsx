import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { MailApi } from '@crawlfoundry/server/mail'
import {
  MailResult,
  MailSettings,
  MailSettingsInput,
  type MailFailure,
} from '@crawlfoundry/contracts/mail'
import { Button, Dialog, Field, Loading, Panel, Select } from '@crawlfoundry/ui'
import { errorLabel, read } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

const mail = hc<MailApi>('/').api.v1.operator.mail
const failures: Record<MailFailure, Label> = {
  connection: 'mailFailConnection',
  timeout: 'mailFailTimeout',
  tls: 'mailFailTls',
  auth: 'mailFailAuth',
  rejected: 'mailFailRejected',
  unavailable: 'mailFailUnavailable',
  setup: 'mailFailSetup',
}
const issues = {
  conflict: 'mailConflict',
  password_required: 'mailPasswordRequired',
  not_configured: 'mailNotConfigured',
} as const
type Draft = {
  host: string
  port: string
  security: 'tls' | 'starttls'
  username: string
  password: string
  sender: string
}

export function InstanceMail() {
  const { t, locale, data } = useSessionPage()
  const session = data.identity.session
  const headers = { 'X-Crawl-Session': session }
  const queryKey = ['operator-mail', session]
  const queries = useQueryClient()
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(mail.$get({}, { init: { signal }, headers }), MailSettings),
    refetchInterval: (query) => (query.state.data?.test?.state === 'pending' ? 3000 : false),
    retry: false,
  })
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [feedback, setFeedback] = useState<Label>()
  if (settings.isLoading) return <Loading label={t('loading')} />
  if (!settings.data) return null
  const current = settings.data
  const form: Draft = draft ?? {
    host: current.host ?? '',
    port: String(current.port ?? 587),
    security: current.security ?? 'starttls',
    username: current.username ?? '',
    password: '',
    sender: current.sender ?? '',
  }
  const parsed = MailSettingsInput.safeParse({
    version: current.version,
    host: form.host,
    port: Number(form.port),
    security: form.security,
    username: form.username.trim() || null,
    ...(form.password ? { password: form.password } : {}),
    sender: form.sender.trim(),
  })
  const edit = (change: Partial<Draft>) => {
    setDraft({ ...form, ...change })
    setFeedback(undefined)
  }
  function run(request: () => Promise<MailResult>, done?: Label) {
    setBusy(true)
    setFeedback(undefined)
    request()
      .then((result) => {
        if (!result.ok) {
          setFeedback(issues[result.issue])
          if (result.issue === 'conflict') setDraft(undefined)
          settings.refetch().catch(() => undefined)
          return
        }
        queries.setQueryData(queryKey, result.settings)
        setDraft(undefined)
        setFeedback(done)
      })
      .catch((error: unknown) => setFeedback(errorLabel(error)))
      .finally(() => setBusy(false))
  }
  const test = current.test
  const status = feedback
    ? t(feedback)
    : !current.configured
      ? t('mailOff')
      : test?.state === 'pending'
        ? t('mailPending')
        : test?.state === 'sent'
          ? t('mailSent', { at: displayDate(test.finishedAt ?? test.createdAt, locale) })
          : test?.state === 'failed'
            ? t('mailFailed', { reason: t(failures[test.failure ?? 'unavailable']) })
            : ''
  return (
    <Panel title={t('mailTitle')}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (parsed.success)
            run(() => read(mail.$post({ json: parsed.data }, { headers }), MailResult), 'mailSaved')
        }}
      >
        <fieldset className="settings-fields" disabled={busy}>
          <Field
            label={t('mailHost')}
            type="text"
            name="smtp-host"
            autoComplete="off"
            maxLength={253}
            value={form.host}
            change={(host) => edit({ host })}
          />
          <Field
            label={t('mailPort')}
            type="text"
            name="smtp-port"
            autoComplete="off"
            maxLength={5}
            value={form.port}
            change={(port) => edit({ port: port.replace(/\D/g, '') })}
          />
          <Select
            label={t('mailSecurity')}
            value={form.security}
            options={[
              { value: 'starttls', label: t('mailStarttls') },
              { value: 'tls', label: t('mailTls') },
            ]}
            change={(security) => edit({ security })}
          />
          <Field
            label={t('mailUser')}
            type="text"
            name="smtp-user"
            autoComplete="off"
            optional
            value={form.username}
            change={(username) => edit({ username })}
          />
          <Field
            label={t('mailPassword')}
            type="password"
            name="smtp-password"
            autoComplete="new-password"
            optional
            maxLength={1024}
            {...(current.passwordSet ? { placeholder: t('mailPasswordKept') } : {})}
            value={form.password}
            change={(password) => edit({ password })}
          />
          <Field
            label={t('mailSender')}
            type="email"
            name="smtp-sender"
            autoComplete="off"
            value={form.sender}
            change={(sender) => edit({ sender })}
          />
          <div className="actions">
            <Button
              type="submit"
              variant={draft ? 'primary' : 'plain'}
              disabled={!draft || !parsed.success}
            >
              {t('save')}
            </Button>
            <Button
              icon="mail"
              disabled={busy || !current.configured || !!draft || test?.state === 'pending'}
              onClick={() => run(() => read(mail.test.$post({ json: {} }, { headers }), MailResult))}
            >
              {t('mailSend')}
            </Button>
            <Button
              icon="trash"
              disabled={busy || !current.configured}
              onClick={() => setConfirm(true)}
            >
              {t('mailRemove')}
            </Button>
          </div>
          <p role="status">{status}</p>
        </fieldset>
      </form>
      {confirm && (
        <Dialog
          title={t('mailRemove')}
          closeLabel={t('close')}
          close={() => {
            if (!busy) setConfirm(false)
          }}
        >
          <div className="stack">
            <p>{t('mailRemoveConfirm')}</p>
            <div className="actions end">
              <Button disabled={busy} onClick={() => setConfirm(false)}>
                {t('cancel')}
              </Button>
              <Button
                icon="trash"
                disabled={busy}
                onClick={() => {
                  setConfirm(false)
                  run(
                    () =>
                      read(
                        mail.remove.$post(
                          { json: { version: current.version, confirmed: true } },
                          { headers },
                        ),
                        MailResult,
                      ),
                    'mailRemoved',
                  )
                }}
              >
                {t('mailRemove')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Panel>
  )
}
