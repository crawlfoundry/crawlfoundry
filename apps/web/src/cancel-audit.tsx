import { useState } from 'react'
import type { Operation } from '@crawlfoundry/contracts/audit'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'

// compact: a square stop button for the page head, labelled for screen readers.
export function CancelAuditAction({ job, compact = false }: { job: Operation; compact?: boolean }) {
  const { t, site, feed, generation, client, locale } = usePage()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  if (!site.canStart || !job.canCancel || job.cancelRequested || job.workspaceId !== site.workspaceId)
    return null
  function close() {
    if (!busy) {
      setOpen(false)
      setError(undefined)
    }
  }
  function cancel() {
    if (busy || generation !== feed.getSnapshot().generation) return
    setBusy(true)
    setError(undefined)
    client
      .cancelAudit(job.operationId)
      .then((result) => {
        if (generation !== feed.getSnapshot().generation) return
        if (
          result.workspaceId !== site.workspaceId ||
          result.operationId !== job.operationId ||
          !result.cancelRequested
        )
          throw new RequestError('proxy')
        setOpen(false)
        feed.refresh()
      })
      .catch((failure: unknown) => {
        if (generation !== feed.getSnapshot().generation) return
        if (failure instanceof RequestError) {
          if (['unauthorized', 'forbidden', 'not_found'].includes(failure.code)) return feed.restart()
          if (failure.code === 'conflict') return feed.refresh()
        }
        setError(failure)
      })
      .finally(() => setBusy(false))
  }
  return (
    <>
      {compact ? (
        <Button
          className="audit-stop"
          aria-label={t('cancelAudit')}
          title={t('cancelAudit')}
          onClick={() => setOpen(true)}
          disabled={busy}
        >
          <span className="audit-stop-mark" aria-hidden="true" />
        </Button>
      ) : (
        <Button onClick={() => setOpen(true)} disabled={busy}>
          {t('cancelAudit')}
        </Button>
      )}
      {open && (
        <Dialog title={t('cancelAuditQuestion')} close={close} closeLabel={t('close')}>
          <div className="stack">
            <div>
              <strong>
                <bdi>{site.domain}</bdi>
              </strong>
              <div className="sub">
                <bdi>{site.organization}</bdi> · {displayDate(job.createdAt, locale)}
              </div>
            </div>
            <p>{t('cancelAuditImpact')}</p>
            {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
            <div className="actions end">
              <Button disabled={busy} onClick={close}>
                {t('keepAudit')}
              </Button>
              <Button disabled={busy} icon={busy ? 'loading' : 'close'} onClick={cancel}>
                {t(error ? 'retry' : 'cancelAudit')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
