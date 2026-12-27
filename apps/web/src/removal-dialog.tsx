import './provider-link.css'
import type { ReactNode } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'

// Asks once before a connection or an account goes.
export function RemovalDialog({
  title,
  label,
  text,
  hint,
  link,
  send,
  close,
}: {
  title: string
  label: string
  text: string
  hint?: string | undefined
  // Where the grant itself ends, at the service.
  link?: ReactNode
  send: () => Promise<unknown>
  close: () => void
}) {
  const { t } = usePage()
  const { run, pending, problem } = useCommand()
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      settled
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="stack">
        <strong className="url-path">{label}</strong>
        <p>{text}</p>
        {hint && <p>{hint}</p>}
        {link && <div className="gp-links">{link}</div>}
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            disabled={pending}
            icon={pending ? 'loading' : 'trash'}
            onClick={() => run(send, close)}
          >
            {title}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
