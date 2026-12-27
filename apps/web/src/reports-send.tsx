import { useState } from 'react'
import { Button, Dialog, Field, Notice, Segments, TextArea } from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { DeliveredReport, ReportDeliveries } from '@crawlfoundry/contracts/shared-reports'
import { displayDate, usePage } from './context.ts'
import { localTime } from './delimited.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { deliveryApi, reportApi } from './reports-api.ts'
import { Recipients, mailState, useReportMail } from './reports-create.tsx'
import { mailLabels } from './reports-library-messages.ts'
import { RowPages } from './reports-preview.tsx'

type Mail = ReportDeliveries['items'][number]
const states: Record<Mail['state'] | 'pending', Label> = {
  pending: 'rlStatePending',
  planned: 'rlStatePlanned',
  sent: 'rlStateSent',
  failed: 'rlStateFailed',
  cancelled: 'rlStateCancelled',
}

// A finished report by mail, now or at a chosen time, and what went out before.
export function SendDialog({ record, close }: { record: DocumentInfo; close: () => void }) {
  const { t, locale, site, data } = usePage()
  const api = reportApi(data.identity.session, site)
  const delivery = deliveryApi(data.identity.session, site)
  const suggestions = useSiteQuery(['report-recipients'], (signal) => delivery.recipients(signal))
  const mails = useSiteQuery(['report-deliveries', record.id], (signal) =>
    api.deliveries(record.id, signal),
  )
  const { run, pending, problem } = useCommand('report-send')
  const submitMail = useReportMail()
  const [list, setList] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [when, setWhen] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState(() => localTime(Date.now() + 3_600_000))
  const [result, setResult] = useState<DeliveredReport | { state: 'existing'; label: Label }>()
  const due = when === 'later' ? new Date(at).getTime() : undefined
  const ready = list.length > 0 && (due === undefined || due > Date.now())
  const refresh = () => {
    mails.refetch().catch(() => undefined)
  }
  return (
    <Dialog
      title={t('rsByMail')}
      closeLabel={t('close')}
      close={close}
      settled={!!result && !list.length}
    >
      <div className="stack compact rs-send">
        <Recipients list={list} change={setList} suggestions={suggestions.data ?? []} />
        <TextArea label={t('rsNote')} rows={2} maxLength={2000} value={note} change={setNote} />
        <div className="rs-template">
          <Segments<'now' | 'later'>
            label={t('rlWhen')}
            value={when}
            change={setWhen}
            options={[
              { value: 'now', label: t('rlNow') },
              { value: 'later', label: t('rlLater') },
            ]}
          />
          {when === 'later' && (
            <Field label={t('rlAt')} type="datetime-local" value={at} change={setAt} />
          )}
        </div>
        {problem}
        {result?.state === 'waiting' && <Notice icon="warning" tone="amber" title={t('rlHeld')} />}
        {result && result.state !== 'waiting' && (
          <p role="status">
            {result.state === 'existing'
              ? t(result.label)
              : result.state === 'sent'
                ? t('rsSentTo', { count: result.queued })
                : t('rlPlanned')}
          </p>
        )}
        <div className="actions">
          <Button onClick={close}>{t('close')}</Button>
          <Button
            variant="primary"
            icon={due === undefined ? 'mail' : 'clock'}
            disabled={!ready || pending}
            onClick={() =>
              run(
                () =>
                  submitMail(
                    record.id,
                    {
                      recipients: list,
                      expiry: '90d',
                      confirmed: true,
                      ...(note.trim() && { note: note.trim() }),
                      ...(due !== undefined && { at: due }),
                    },
                    (input) => api.deliver(record.id, input),
                  ),
                ({ answer, previous }) => {
                  setResult(previous ? { state: 'existing', label: previous } : answer)
                  setList([])
                  refresh()
                },
              )
            }
          >
            {due === undefined
              ? list.length
                ? t('rlSend', { count: list.length })
                : t('rsCreateSendNone')
              : t('rlPlan')}
          </Button>
        </div>
        <ResultPanel query={mails}>
          {({ items }) =>
            items.length > 0 && (
              <RowPages label={t('rlList')} items={items} size={2}>
                {(mail) => (
                  <li key={mail.id}>
                    <span>
                      <strong>
                        {t(states[mailState(mail)], { date: displayDate(mail.at, locale) })}
                      </strong>
                      <small>
                        {mail.recipients
                          .map((r) =>
                            mail.state === 'sent' && r.state !== 'sent'
                              ? r.address +
                                ' (' +
                                t(r.state === 'failed' ? 'rsFailed' : 'rsQueued') +
                                ')'
                              : r.address,
                          )
                          .join(', ')}
                        {mail.failure && ' · ' + t(mailLabels[mail.failure])}
                      </small>
                    </span>
                    {mail.state === 'planned' && (
                      <Button
                        disabled={pending}
                        onClick={() =>
                          run(
                            () => api.cancelDelivery(mail.id),
                            () => {
                              setResult(undefined)
                              refresh()
                            },
                          )
                        }
                      >
                        {t('rlCancelMail')}
                      </Button>
                    )}
                  </li>
                )}
              </RowPages>
            )
          }
        </ResultPanel>
      </div>
    </Dialog>
  )
}
