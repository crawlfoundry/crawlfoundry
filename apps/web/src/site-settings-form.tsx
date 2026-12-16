import { useId, type ReactNode } from 'react'
import { Button, Notice, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

export function SettingsSection({
  title,
  subtitle,
  children,
  save,
}: {
  title: string
  subtitle: string
  children: ReactNode
  save?: () => void
}) {
  const id = useId()
  return (
    <Panel className="site-setting">
      <header className="site-setting-head">
        <h2 id={id}>{title}</h2>
        <p>{subtitle}</p>
      </header>
      {save ? (
        <form
          aria-labelledby={id}
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          {children}
        </form>
      ) : (
        children
      )}
    </Panel>
  )
}

export function SaveSettings({
  dirty,
  status,
  blocked = false,
  busy = false,
  readOnly = false,
  discard,
}: {
  dirty: boolean
  status?: string | undefined
  blocked?: boolean
  busy?: boolean
  readOnly?: boolean
  discard: () => void
}) {
  const { t } = usePage()
  return (
    <footer className="site-setting-foot">
      <span className="sub" role="status">
        {readOnly
          ? t('preferencesDenied')
          : busy
            ? t('ssSaving')
            : (status ?? (dirty ? null : t('unchanged')))}
      </span>
      {!readOnly && (
        <div className="actions">
          {dirty && (
            <Button variant="ghost" onClick={discard} disabled={busy}>
              {t('ssDiscard')}
            </Button>
          )}
          <Button type="submit" disabled={!dirty || blocked || busy}>
            {t('save')}
          </Button>
        </div>
      )}
    </footer>
  )
}

export function ChangedElsewhere({ reload }: { reload: () => void }) {
  const { t } = usePage()
  return (
    <Notice
      title={t('saveConflict')}
      tone="amber"
      action={<Button onClick={reload}>{t('discardAndLoad')}</Button>}
    />
  )
}
