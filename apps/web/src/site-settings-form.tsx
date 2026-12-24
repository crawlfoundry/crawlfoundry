import { useId, type ReactNode } from 'react'
import { Button, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'

export function SettingsSection({
  title,
  subtitle,
  tools,
  children,
}: {
  title: string
  subtitle?: string | undefined
  tools?: ReactNode
  children: ReactNode
}) {
  const id = useId()
  return (
    <Panel className="site-setting">
      <section aria-labelledby={id}>
        <header className="site-setting-head">
          <div>
            <h2 id={id}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          {tools}
        </header>
        {children}
      </section>
    </Panel>
  )
}

// One value of a card with the button that opens its dialog.
export function SettingRow({
  label,
  value,
  hint,
  action,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="setting-item">
      <div className="setting-value">
        <span className="sub">{label}</span>
        <strong>{value}</strong>
        {hint && <p className="sub">{hint}</p>}
      </div>
      {action}
    </div>
  )
}

// Every single change is edited and confirmed in its own dialog.
export function SettingDialog({
  title,
  label,
  close,
  save,
  busy,
  blocked = false,
  notice,
  children,
}: {
  title: string
  // The confirming button. Without it the dialog saves.
  label?: string
  close: () => void
  save: () => void
  busy: boolean
  blocked?: boolean
  notice?: ReactNode
  children: ReactNode
}) {
  const { t } = useSessionPage()
  const dismiss = () => {
    if (!busy) close()
  }
  return (
    <Dialog title={title} close={dismiss} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && !blocked) save()
        }}
      >
        <fieldset className="settings-fields" disabled={busy}>
          {children}
        </fieldset>
        {notice}
        <div className="actions end">
          <Button disabled={busy} onClick={dismiss}>
            {t('cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={busy || blocked}>
            {busy ? t('ssSaving') : (label ?? t('save'))}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export function ChangedElsewhere({ reload }: { reload: () => void }) {
  const { t } = useSessionPage()
  return (
    <Notice
      title={t('saveConflict')}
      tone="amber"
      action={<Button onClick={reload}>{t('discardAndLoad')}</Button>}
    />
  )
}
