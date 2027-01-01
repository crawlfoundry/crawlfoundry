import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { announce } from './closure-api.ts'
import { RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { copyText } from './program-copy.tsx'
import { ChangedElsewhere } from './site-settings-form.tsx'

// One detail of a card. The pencil turns the line itself into its fields, several lines may be
// open at once, so nothing that was typed gets lost.
export function DetailRow({
  label,
  tip,
  value,
  hint,
  action,
  back = false,
}: {
  label: string
  // Explains the detail when the pointer rests on its name.
  tip?: string
  value: ReactNode
  hint?: ReactNode
  action?: ReactNode
  // Its fields were just closed, so the keyboard goes back to the pencil.
  back?: boolean
}) {
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (back) row.current?.querySelector<HTMLElement>(':scope > .btn')?.focus({ preventScroll: true })
  }, [back])
  return (
    <div className="detail-row" role="group" aria-label={label} ref={row}>
      <Name label={label} tip={tip} />
      <div className="detail-value">
        <strong>{value}</strong>
        {hint && <p className="sub">{hint}</p>}
      </div>
      {action}
    </div>
  )
}
const Name = ({ label, tip }: { label: string; tip?: string | undefined }) => (
  <span className="detail-name sub">{tip ? <abbr title={tip}>{label}</abbr> : label}</span>
)

export function Pencil({ label, begin }: { label: string; begin: () => void }) {
  const { t } = useSessionPage()
  const name = t('ssChangeOf', { name: label })
  return (
    <Button
      variant="ghost"
      className="icon-only"
      icon="edit"
      aria-label={name}
      title={name}
      onClick={begin}
    />
  )
}

export function OpenRow({
  label,
  tip,
  busy,
  blocked,
  error,
  save,
  close,
  reload,
  children,
}: {
  label: string
  tip?: string
  busy: boolean
  blocked: boolean
  error: unknown
  save: () => void
  close: () => void
  // Loads what somebody else saved meanwhile.
  reload: () => void
  children: ReactNode
}) {
  const { t } = useSessionPage()
  const row = useRef<HTMLFormElement>(null)
  useEffect(() => {
    row.current?.querySelector<HTMLElement>('input, select, [aria-pressed="true"]')?.focus()
  }, [])
  const dismiss = () => {
    if (!busy) close()
  }
  const conflict = error instanceof RequestError && error.code === 'conflict'
  return (
    <form
      ref={row}
      className="detail-row open"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && !blocked && !conflict) save()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) dismiss()
      }}
    >
      <Name label={label} tip={tip} />
      <fieldset className="detail-value" disabled={busy}>
        {children}
        {conflict ? (
          <ChangedElsewhere reload={reload} />
        ) : (
          error !== undefined && <LoadProblem error={error} retry={save} />
        )}
      </fieldset>
      <div className="detail-actions">
        <Button type="submit" variant="primary" disabled={busy || blocked || conflict}>
          {t(busy ? 'ssSaving' : 'save')}
        </Button>
        <Button
          variant="ghost"
          className="icon-only"
          icon="close"
          disabled={busy}
          aria-label={t('cancel')}
          title={t('cancel')}
          onClick={dismiss}
        />
      </div>
    </form>
  )
}

// Whether a line is open or was just closed.
export function useRow() {
  const [state, turn] = useState<'rest' | 'open' | 'back'>('rest')
  return {
    open: state === 'open',
    back: state === 'back',
    begin: () => turn('open'),
    close: () => turn('back'),
    // After saving. The message stays while the page around the line loads again.
    saved: (text: string) => {
      turn('back')
      announce({ text })
    },
  }
}

export function CopyIcon({ text, label }: { text: string; label: string }) {
  const { t } = useSessionPage()
  const [done, setDone] = useState<boolean>()
  useEffect(() => {
    if (done === undefined) return
    const timer = window.setTimeout(() => setDone(undefined), 2200)
    return () => window.clearTimeout(timer)
  }, [done])
  const name = done === undefined ? label : t(done ? 'copied' : 'copyFailed')
  return (
    <Button
      variant="ghost"
      className="icon-only"
      icon={done ? 'check' : 'copy'}
      aria-label={name}
      title={name}
      onClick={() => {
        copyText(text)
          .then(setDone)
          .catch(() => setDone(false))
      }}
    />
  )
}
