import './entry.css'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { encode } from 'uqr'
import type { FactorChange, FactorResult } from '@crawlfoundry/contracts/factor'
import { Button, Dialog, Field } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { CodeField, EntryForm } from './entry.tsx'
import { factorApi } from './factor-api.ts'
import type { Label } from './messages.ts'
import { Problem, Submit } from './signup.tsx'
import { SettingsSection } from './site-settings-form.tsx'
import { spareCodes } from './spare-codes.tsx'

const issues = { password: 'acWrong', code: 'suCodeWrong', conflict: 'acConflict' } as const

export function useFactor() {
  const { session } = useSessionPage().data.identity
  return useQuery({
    queryKey: ['factor', session],
    queryFn: ({ signal }) => factorApi.state(session, signal),
    retry: false,
    gcTime: 0,
  })
}
function useFactorChange() {
  const { data, feed } = useSessionPage()
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const change = (
    command: FactorChange,
    done: (result: Extract<FactorResult, { ok: true }>) => void,
  ) => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    factorApi
      .change(data.identity.session, command)
      .then((result) => {
        if (!result.ok) return setError(issues[result.issue])
        done(result)
        // On and off come with a new session, everything loads again with it.
        if (command.action === 'confirm' || command.action === 'off') return feed.restart()
        return queries.invalidateQueries({ queryKey: ['factor'] })
      })
      .catch((e: unknown) => setError(errorLabel(e)))
      .finally(() => setBusy(false))
  }
  return { busy, error, change, clear: () => setError(undefined) }
}

function Qr({ value, label }: { value: string; label: string }) {
  const { data, size } = encode(value, { ecc: 'M', border: 0 })
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('')
  return (
    <svg className="factor-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      <path d={path} />
    </svg>
  )
}

// Password, then the app and its first code.
function FactorSetup() {
  const { t } = useSessionPage()
  const { busy, error, change, clear } = useFactorChange()
  const [password, setPassword] = useState('')
  // The spare codes come with the first step. They count once the app has proven itself.
  const [setup, setSetup] = useState<Extract<FactorResult, { ok: true }>>()
  const [code, setCode] = useState('')
  if (!setup?.setup)
    return (
      <EntryForm
        focus
        submit={() => {
          if (password)
            change({ action: 'start', password }, (result) => {
              setPassword('')
              setSetup(result)
            })
        }}
      >
        <p>{t('sfStartText')}</p>
        <Field
          type="password"
          name="password"
          label={t('acCurrent')}
          autoComplete="current-password"
          maxLength={128}
          value={password}
          change={(next) => {
            clear()
            setPassword(next)
          }}
        />
        <Problem t={t} error={error} />
        <Submit busy={busy} ready={!!password}>
          {t('suNext')}
        </Submit>
      </EntryForm>
    )
  return (
    <EntryForm
      key="code"
      submit={() => {
        if (code.length === 6)
          change({ action: 'confirm', code }, () => spareCodes.set(setup.codes ?? []))
      }}
    >
      <p>{t('sfScan')}</p>
      <Qr value={setup.setup.uri} label={t('sfQr')} />
      <details className="entry-note">
        <summary>{t('sfByHand')}</summary>
        <p>
          <code className="factor-secret">{setup.setup.secret.replace(/(.{4})(?=.)/g, '$1 ')}</code>
        </p>
      </details>
      <CodeField
        label={t('sfFirstCode')}
        value={code}
        change={(next) => {
          clear()
          setCode(next)
        }}
      />
      <Problem t={t} error={error} />
      <Submit busy={busy} ready={code.length === 6}>
        {t('sfConfirm')}
      </Submit>
    </EntryForm>
  )
}

// New spare codes or no second step any more. Both ask for the password.
function FactorPassword({ action, close }: { action: 'codes' | 'off'; close: () => void }) {
  const { t } = useSessionPage()
  const { busy, error, change, clear } = useFactorChange()
  const [password, setPassword] = useState('')
  return (
    <Dialog
      title={t(action === 'codes' ? 'sfNewCodes' : 'sfOffTitle')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="factor-form">
        <EntryForm
          focus
          submit={() => {
            if (password)
              change({ action, password }, ({ codes }) => {
                if (codes) spareCodes.set(codes)
                close()
              })
          }}
        >
          <p>{t(action === 'codes' ? 'sfNewCodesText' : 'sfOffText')}</p>
          <Field
            type="password"
            name="password"
            label={t('acCurrent')}
            autoComplete="current-password"
            maxLength={128}
            value={password}
            change={(next) => {
              clear()
              setPassword(next)
            }}
          />
          <Problem t={t} error={error} />
          <div className="actions end">
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Submit busy={busy} ready={!!password}>
              {t(action === 'codes' ? 'sfNewCodes' : 'sfOff')}
            </Submit>
          </div>
        </EntryForm>
      </div>
    </Dialog>
  )
}

// One row in the account settings. Nothing where the server has no second step.
export function FactorSetting() {
  const { t } = useSessionPage()
  const { data } = useFactor()
  const [open, setOpen] = useState<'setup' | 'codes' | 'off'>()
  if (!data) return null
  const close = () => setOpen(undefined)
  return (
    <div className="setting-item">
      <div>
        {t('sfTitle')}
        <div className="sub">
          {data.enabled ? t('sfOn', { count: data.codesLeft ?? 0 }) : t('sfOffHint')}
        </div>
      </div>
      <div className="actions">
        {data.enabled && <Button onClick={() => setOpen('codes')}>{t('sfNewCodes')}</Button>}
        {/* The operator of a hosted installation cannot switch it off. */}
        {!(data.enabled && data.required) && (
          <Button icon="shield" onClick={() => setOpen(data.enabled ? 'off' : 'setup')}>
            {t(data.enabled ? 'sfOff' : 'sfSetUp')}
          </Button>
        )}
      </div>
      {open === 'setup' && (
        <Dialog title={t('sfSetUpTitle')} closeLabel={t('close')} close={close}>
          <div className="factor-form">
            <FactorSetup />
          </div>
        </Dialog>
      )}
      {(open === 'codes' || open === 'off') && <FactorPassword action={open} close={close} />}
    </div>
  )
}

// In front of the operator's pages while the server still refuses it.
export function FactorGate() {
  const { t } = useSessionPage()
  return (
    <SettingsSection title={t('sfGateTitle')} subtitle={t('sfGateText')}>
      <div className="factor-form factor-gate">
        <FactorSetup />
      </div>
    </SettingsSection>
  )
}
