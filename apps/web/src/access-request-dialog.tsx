import { useState } from 'react'
import type { RequestLevel } from '@crawlfoundry/contracts/access-requests'
import { Button, Dialog, Loading, Select, TextArea } from '@crawlfoundry/ui'
import { askableLevels, type AccessRequestState } from './access-request.ts'
import { useSessionPage } from './context.ts'

const levels = { customer: 'tmCustomer', read: 'tmRead', edit: 'tmEdit', manage: 'tmManage' } as const
const help = {
  customer: 'tmCustomerHelp',
  read: 'tmReadHelp',
  edit: 'tmEditHelp',
  manage: 'tmManageHelp',
} as const

// The modal behind "Ask <name>" of a locked view: target, level prefilled with
// the smallest that unlocks the view, and one optional sentence.
export function AccessRequestDialog({
  request,
  minimum,
  close,
}: {
  request: AccessRequestState
  minimum: RequestLevel
  close: () => void
}) {
  const { t } = useSessionPage()
  const [reason, setReason] = useState('')
  const { contact, receipt, busy, problem, status } = request
  const name = contact?.name ?? ''
  if (receipt)
    return (
      <Dialog
        title={t('rqSent', { name: receipt.approver })}
        close={close}
        closeLabel={t('close')}
        settled
      >
        <div className="stack">
          <p>{t('rqSentHint', { name: receipt.approver })}</p>
          <div className="actions end">
            <Button variant="primary" onClick={close}>
              {t('gotIt')}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  return (
    <Dialog
      title={t('rqAskTitle')}
      close={() => {
        if (!busy) close()
      }}
      closeLabel={t('close')}
    >
      {status === 'loading' ? (
        <Loading label={t('loading')} />
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            request.send(reason).catch(() => undefined)
          }}
        >
          <fieldset className="stack" disabled={busy || status === 'unavailable'}>
            <div className="field">
              <span>{t('tmScope')}</span>
              <strong>
                <bdi>{request.label ?? t('tmAll')}</bdi>
              </strong>
            </div>
            <div className="field">
              <span>{t('tmLevel')}</span>
              <Select<RequestLevel>
                label={t('tmLevel')}
                value={request.level}
                options={askableLevels(minimum).map((value) => ({ value, label: t(levels[value]) }))}
                change={request.setLevel}
              />
              <span className="sub">{t(help[request.level])}</span>
            </div>
            <TextArea
              label={t('rqReason')}
              value={reason}
              change={setReason}
              rows={2}
              maxLength={280}
              placeholder={t('rqReasonHint')}
            />
            {status === 'pending' && <p className="sub">{t('rqPending')}</p>}
            {contact && <p className="sub">{t('rqWho', { name })}</p>}
          </fieldset>
          {(problem ?? (status === 'unavailable' ? 'rqHasAccess' : undefined)) && (
            <p role="alert">{t(problem ?? 'rqHasAccess')}</p>
          )}
          <div className="actions end">
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !contact || status === 'unavailable'}
              icon={busy ? 'loading' : undefined}
            >
              {t('rqSend')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
