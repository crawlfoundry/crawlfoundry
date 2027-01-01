import { useEffect, useState } from 'react'
import {
  Button,
  Dialog,
  Field,
  Loading,
  Notice,
  ReadonlyField,
  Segments,
  StepDialog,
  TextArea,
} from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { DeliveredReport } from '@crawlfoundry/contracts/shared-reports'
import { displayDate, usePage } from './context.ts'
import { localTime } from './delimited.ts'
import { RequestError } from './api.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { deliveryApi, reportApi } from './reports-api.ts'
import { Recipients, mailState, useReportMail, useReportPdf } from './reports-create.tsx'
import { mailLabels } from './reports-library-messages.ts'
import {
  ConnectRecipients,
  Hint,
  MailMissing,
  useMailOutcome,
  MailPeople,
  mailOf,
  moving,
  reportUrl,
  sendLabel,
  useMailWay,
  type Mail,
  type MailWay,
} from './reports-mail.tsx'
import { RowPages, Turn } from './reports-preview.tsx'
import { copyText } from './program-copy.tsx'
import { publicLinkApi } from './shared-reports-api.ts'

const pdfReason = {
  too_large: 'rsPdfLarge',
  not_shared: 'rsPdfPrivate',
  print_failed: 'rsPdfFailed',
} as const

// Through Connect every address has its own state, so no single one speaks for all.
const throughConnect = (mail: Mail) => mail.recipients.some(({ connect }) => connect)
const headline = (mail: Mail) =>
  mail.state === 'sent' && throughConnect(mail) ? 'rxSentOn' : states[mailState(mail)]
const states: Record<Mail['state'] | 'pending', Label> = {
  pending: 'rlStatePending',
  planned: 'rlStatePlanned',
  sent: 'rlStateSent',
  failed: 'rlStateFailed',
  cancelled: 'rlStateCancelled',
}

type Way = {
  record: DocumentInfo
  close: () => void
  mail: MailWay
  list: string[]
  setList: (list: string[]) => void
}

// The browser normalizes a skipped local hour to a different time.
function deliveryTime(when: 'now' | 'later', at: string) {
  const due = when === 'later' ? new Date(at).getTime() : undefined
  const skipped = due !== undefined && Number.isFinite(due) && localTime(due) !== at.slice(0, 16)
  return { due, skipped, valid: !skipped && (due === undefined || due > Date.now()) }
}

// A finished report by mail, now or at a chosen time, and what went out before.
export function SendDialog({ record, close }: { record: DocumentInfo; close: () => void }) {
  const { t } = usePage()
  const mail = useMailWay()
  const [list, setList] = useState<string[]>([])
  const props = { record, close, mail, list, setList }
  if (mail.way === 'connect') return <ByConnect {...props} />
  if (mail.way === 'smtp') return <ByServer {...props} />
  return (
    <Dialog title={t('rsByMail')} closeLabel={t('close')} close={close} settled>
      {mail.way === null ? (
        <div className="stack compact">
          <MailMissing mail={mail} main />
          <PastMails record={record} />
        </div>
      ) : (
        <div className="rs-waiting">
          <ResultPanel query={mail.query}>{() => <Loading label={t('loading')} />}</ResultPanel>
        </div>
      )}
    </Dialog>
  )
}

const usePastMails = (record: DocumentInfo) => {
  const { site, data } = usePage()
  const api = reportApi(data.identity.session, site)
  return useSiteQuery(
    ['report-deliveries', record.id],
    (signal) => api.deliveries(record.id, signal),
    true,
    ({ items }) => items.some(moving),
  )
}

function ByServer({ record, close, mail, list, setList }: Way) {
  const { t, site, data } = usePage()
  const api = reportApi(data.identity.session, site)
  const delivery = deliveryApi(data.identity.session, site)
  const suggestions = useSiteQuery(['report-recipients'], (signal) => delivery.recipients(signal))
  const mails = usePastMails(record)
  const { run, pending, problem, error } = useCommand('report-send')
  const { learn } = mail
  useEffect(() => learn(error), [learn, error])
  const submitMail = useReportMail()
  const pdf = useReportPdf()
  const [note, setNote] = useState('')
  const [when, setWhen] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState(() => localTime(Date.now() + 3_600_000))
  const [result, setResult] = useState<DeliveredReport | { state: 'existing'; label: Label }>()
  const { due, skipped, valid } = deliveryTime(when, at)
  const ready = list.length > 0 && valid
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
        {pdf.field}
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
            <Field label={t('rlAt')} type="datetime-local" value={at} change={setAt} invalid={skipped} />
          )}
          {skipped && <p role="alert">{t('rlSkippedTime')}</p>}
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
                      ...pdf.input,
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
        <PastMails record={record} cancelled={() => setResult(undefined)} />
      </div>
    </Dialog>
  )
}

// Through Connect: first who gets it, then what became of it, with the earlier mails behind.
function ByConnect({ record, close, mail: way, list, setList }: Way) {
  const { t, locale, site, data } = usePage()
  const api = reportApi(data.identity.session, site)
  const links = publicLinkApi(data.identity.session, site)
  const mails = usePastMails(record)
  const { run, pending, problem, error } = useCommand('report-send')
  const submitMail = useReportMail()
  const [when, setWhen] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState(() => localTime(Date.now() + 3_600_000))
  const [held, setHeld] = useState(false)
  // The mail this window sent. `true` for one whose answer was lost.
  const [sent, setSent] = useState<Mail | string | true>()
  const [chosen, turn] = useState<number>()
  const [link, setLink] = useState<{ url: string; copied?: boolean }>()
  const [step, setStep] = useState(0)
  const { due, skipped, valid } = deliveryTime(when, at)
  const past = mails.data?.items ?? []
  // This report may already be there, so it does not leave a second time.
  const unclear = (address: string) =>
    past.some(({ recipients }) => recipients.some((r) => r.connect?.unclear && r.address === address))
  const mail: MailWay = {
    ...way,
    consent: (address) => (unclear(address) ? 'unclear' : way.consent(address)),
  }
  const label = sendLabel(t, list, mail)
  const fresh = typeof sent === 'object' && !past.some(({ linkId }) => linkId === sent.linkId)
  const items = fresh ? [sent, ...past] : past
  const own = items.findIndex(({ id, linkId }) =>
    typeof sent === 'object' ? linkId === sent.linkId : id === sent,
  )
  const page = Math.min(chosen ?? Math.max(own, 0) + 1, items.length)
  const shown = items[page - 1]
  const refresh = () => {
    mails.refetch().catch(() => undefined)
  }
  const share = () =>
    run(async () => {
      const url =
        link?.url ?? reportUrl(await links.create(record.id, { expiry: '90d', confirmed: true }))
      return { url, copied: await copyText(url) }
    }, setLink)
  const send = (go: () => void) =>
    run(
      () =>
        submitMail(
          record.id,
          {
            recipients: list.filter((address) => !unclear(address)),
            expiry: '90d',
            confirmed: true,
            ...(due !== undefined && { at: due }),
          },
          (input) => api.deliver(record.id, input),
        ),
      ({ answer }) => {
        setHeld(answer?.state === 'waiting')
        if (answer?.state === 'waiting') return
        if (answer?.state === 'sent') setLink({ url: reportUrl(answer.link) })
        setSent(answer ? (answer.state === 'sent' ? mailOf(answer) : answer.id) : true)
        refresh()
        go()
      },
    )
  // Without a clipboard the link still shows and can be copied by hand.
  const wrongDomain = error instanceof RequestError && error.fields.some(({ path }) => path === 'domain')
  // Without HTTPS nothing reaches the clipboard, so the link stands where the date was.
  const copied = link?.copied === false && <ReadonlyField label={t('rsLink')} value={link.url} />
  const instead =
    (wrongDomain && <Hint wrong>{t('rxFailDomain')}</Hint>) ||
    problem ||
    (held && <Hint>{t('rlHeld')}</Hint>)
  return (
    <StepDialog
      title={t('rsByMail')}
      closeLabel={t('close')}
      close={close}
      busy={pending}
      settled={!!sent}
      turned={setStep}
      steps={[
        {
          id: 'recipients',
          label: t('rsRecipients'),
          ready: !!label && valid,
          next: {
            label: due === undefined ? (label ?? t('rsCreateSendNone')) : t('rlPlan'),
            icon: due === undefined ? 'mail' : 'clock',
            run: send,
          },
          content: (go) => (
            <>
              <ConnectRecipients
                list={list}
                change={setList}
                mail={mail}
                more={
                  past.length > 0 && (
                    <Button variant="link" onClick={() => go(1)}>
                      {t('rxEarlier')}
                    </Button>
                  )
                }
              >
                {step === 0 &&
                  (skipped ? (
                    <Hint wrong>{t('rlSkippedTime')}</Hint>
                  ) : (
                    instead || (copied && <div className="rs-hint">{copied}</div>)
                  ))}
              </ConnectRecipients>
              <div className="rs-when">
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
                  <Field
                    label={t('rlAt')}
                    type="datetime-local"
                    value={at}
                    change={setAt}
                    invalid={skipped}
                  />
                )}
              </div>
            </>
          ),
        },
        {
          id: 'sent',
          label: t('rxStepSent'),
          closed: !!sent,
          content: shown ? (
            <>
              <div className="rs-foot">
                {copied || (
                  <strong>
                    {t(shown.state === 'sent' ? 'rxSentOn' : states[shown.state], {
                      date: displayDate(shown.at, locale),
                    })}
                  </strong>
                )}
                <Turn page={page} pages={items.length} go={turn} />
              </div>
              <MailPeople mail={shown} known={way.consent} />
              {step === 1 && instead}
              {shown.state === 'planned' && (
                <div className="actions">
                  <Button onClick={() => run(() => api.cancelDelivery(shown.id), refresh)}>
                    {t('rlCancelMail')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <ResultPanel query={mails}>{() => null}</ResultPanel>
          ),
        },
      ]}
      other={{ label: t(link?.copied ? 'rsCopied' : 'rxCopyLink'), run: share }}
      finish={{ label: t('rxDone'), run: close }}
    />
  )
}

// What went out before and what is planned, with the way to stop it.
// Addresses with the same reason stand together, so five of them stay short.
function Reasons({ mail }: { mail: Mail }) {
  const describe = useMailOutcome()
  const groups = new Map<string, string[]>()
  for (const recipient of mail.recipients) {
    const { text } = describe(mail, recipient, () => 'confirmed')
    groups.set(text, [...(groups.get(text) ?? []), recipient.address])
  }
  return [...groups].map(([text, addresses]) => (
    <small key={text}>{addresses.join(', ') + ': ' + text}</small>
  ))
}

function PastMails({ record, cancelled }: { record: DocumentInfo; cancelled?: () => void }) {
  const { t, locale, site, data } = usePage()
  const api = reportApi(data.identity.session, site)
  const mails = usePastMails(record)
  const { run, pending, problem } = useCommand('report-send-cancel')
  return (
    <>
      {problem}
      <ResultPanel query={mails}>
        {({ items }) =>
          items.length > 0 && (
            <RowPages label={t('rlList')} items={items} size={items.some(throughConnect) ? 1 : 2}>
              {(mail) => (
                <li key={mail.id}>
                  <span>
                    <strong>{t(headline(mail), { date: displayDate(mail.at, locale) })}</strong>
                    {throughConnect(mail) ? (
                      <Reasons mail={mail} />
                    ) : (
                      <small>
                        {mail.recipients
                          .map((r) => {
                            const label = r.state === 'failed' ? 'rsFailed' : 'rsQueued'
                            const state =
                              mail.state === 'sent' && r.state !== 'sent' ? ' (' + t(label) + ')' : ''
                            return (
                              r.address +
                              state +
                              (r.pdfFailure ? ' · ' + t(pdfReason[r.pdfFailure]) : '')
                            )
                          })
                          .join(', ')}
                        {mail.failure && ' · ' + t(mailLabels[mail.failure])}
                      </small>
                    )}
                  </span>
                  {mail.state === 'planned' && (
                    <Button
                      disabled={pending}
                      onClick={() =>
                        run(
                          () => api.cancelDelivery(mail.id),
                          () => {
                            cancelled?.()
                            mails.refetch().catch(() => undefined)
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
    </>
  )
}
