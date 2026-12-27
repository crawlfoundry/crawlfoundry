import './form-dialog.css'
import { useRef, useState, type ReactNode } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useWords } from './context.ts'
import type { Label } from './messages.ts'

// One form for every intervention: it runs once at a time, stays open when it
// fails and says what happened.
export function Form({
  title,
  label,
  ready,
  close,
  run,
  failure,
  done,
  children,
}: {
  title: string
  label: string
  ready: boolean
  close: () => void
  run: () => Promise<unknown>
  failure?: (error: unknown) => Label | undefined
  // What the closed dialog would hide, such as a sent mail.
  done?: string
  children: ReactNode
}) {
  const { t } = useWords()
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [finished, setFinished] = useState(false)
  const [error, setError] = useState<Label>()
  const submit = () => {
    if (running.current || !ready) return
    running.current = true
    setBusy(true)
    setError(undefined)
    run()
      .then(() => (done ? setFinished(true) : close()))
      .catch((e: unknown) => setError(failure?.(e) ?? errorLabel(e)))
      .finally(() => {
        running.current = false
        setBusy(false)
      })
  }
  return (
    <Dialog
      title={title}
      close={() => {
        if (!running.current) close()
      }}
      closeLabel={t('close')}
      settled={finished}
    >
      {finished ? (
        <div className="stack">
          <p role="status">{done}</p>
          <div className="actions end">
            <Button variant="primary" onClick={close}>
              {t('gotIt')}
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <fieldset className="stack form-fields" disabled={busy}>
            {children}
          </fieldset>
          {error && (
            <p role="alert" className="feature-error">
              {t(error)}
            </p>
          )}
          <div className="actions end">
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !ready}>
              {label}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
