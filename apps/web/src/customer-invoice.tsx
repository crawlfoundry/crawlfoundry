import { useCallback, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Invoice, InvoiceView, MerchantSale } from '@crawlfoundry/contracts/customer-invoice'
import { CheckoutId } from '@crawlfoundry/contracts/checkout'
import {
  Button,
  Check,
  Dialog,
  EmptyState,
  GhostGrid,
  GhostList,
  Loading,
  Notice,
  PageHeader,
  Pager,
  Panel,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { displayDate } from './context.ts'
import { useInvoices } from './customer-invoice-api.ts'
import { blockText, countryName, InvoiceDetailsForm } from './customer-invoice-details.tsx'
import { downloadBlob } from './delimited.ts'
import { ResultPanel } from './feature-state.tsx'
import type { Label, Locale } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { paymentApi } from './payments-api.ts'
import { TopUpButton } from './top-up.tsx'
import { openDocument, sourceNames } from './top-up-data.ts'
import './customer-invoice.css'

const pageSize = 8
const kinds = {
  invoice: 'ciKindInvoice',
  correction: 'ciKindCorrection',
  amendment: 'ciKindAmendment',
} as const satisfies Record<Invoice['kind'], Label>
// The day as printed on the document, wherever the reader is.
const issued = ({ issuedAt }: { issuedAt: number }, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'Europe/Berlin' }).format(issuedAt)
const own = (item: Invoice | MerchantSale): item is Invoice => item.kind !== 'merchant'

// The invoices for topped-up balance with the details they are written with.
export function CustomerInvoices(page: OrganizationPage) {
  const [number, setNumber] = useState(1)
  const { query } = useInvoices(page, number)
  const head = <PageHeader title={page.t('ciTitle')} />
  return (
    <ResultPanel query={query} head={head}>
      {(invoices) => (
        <div className="stack">
          {head}
          <Documents {...page} invoices={invoices} number={number} turn={setNumber} />
        </div>
      )}
    </ResultPanel>
  )
}

function Documents({
  invoices,
  number,
  turn,
  ...page
}: OrganizationPage & { invoices: InvoiceView; number: number; turn: (page: number) => void }) {
  const { t, locale, data, view } = page
  const { items, total } = invoices
  const [chosen, setChosen] = useState<Invoice['id']>()
  const [large, setLarge] = useState<Invoice['id']>()
  const [editing, setEditing] = useState(false)
  const [warning, setWarning] = useState<Label>()
  const documents = items.filter(own)
  const shown = documents.find((item) => item.id === chosen) ?? documents[0]
  const details = <Details {...page} invoices={invoices} edit={() => setEditing(true)} />
  const dialog = editing && (
    <EditDetails
      {...page}
      invoices={invoices}
      document={shown?.kind === 'invoice' ? shown : undefined}
      close={() => setEditing(false)}
    />
  )
  if (!total)
    return (
      <>
        <EmptyState
          state="start"
          title={t('ciNothing')}
          note={t('ciNothingText')}
          action={<TopUpButton {...page} variant="primary" />}
          backdrop={
            <GhostGrid columns="2fr 3fr">
              <GhostList label={t('ciTitle')} />
              <GhostList label={t('ciDocument')} rows={7} />
            </GhostGrid>
          }
        />
        <div className="ci-wide">{details}</div>
        {dialog}
      </>
    )
  const api = paymentApi(data.identity.session, view.organization)
  const list = (
    <Panel title={t('ciTitle')}>
      {warning && <Notice alert title={t(warning)} />}
      <ul className="ci-list">
        {items.map((item) => (
          <li key={item.id}>
            <Button
              variant="ghost"
              aria-current={(own(item) && item.id === shown?.id) || undefined}
              onClick={() => {
                setWarning(undefined)
                if (own(item)) {
                  setChosen(item.id)
                  // Without room beside the list the invoice opens as a window.
                  if (document.querySelector('.ci-preview')?.getClientRects().length === 0)
                    setLarge(item.id)
                } else
                  openDocument(api, CheckoutId.parse(item.id)).then(setWarning).catch(page.feed.fail)
              }}
            >
              <span>
                <strong>
                  {own(item)
                    ? item.number
                    : t('ciKindMerchant', { provider: sourceNames[item.merchant] })}
                </strong>
                <small>
                  {issued(item, locale)}
                  {own(item) && ' · ' + t(kinds[item.kind])}
                  {item.test && ' · ' + t('payTest')}
                </small>
              </span>
              <b>{euro(item.grossCents, locale)}</b>
            </Button>
          </li>
        ))}
      </ul>
      {total > pageSize && (
        <Pager
          page={number}
          pageSize={pageSize}
          sizes={[pageSize]}
          total={total}
          change={({ page: next }) => {
            setChosen(undefined)
            turn(next)
          }}
          text={pagerText(t, locale)}
        />
      )}
    </Panel>
  )
  return (
    <>
      {shown ? (
        <div className="ci-two">
          <div className="ci-left">
            {list}
            {details}
          </div>
          <Panel
            className="ci-preview"
            title={shown.number}
            tools={
              <Actions key={shown.id} {...page} item={shown}>
                <Button aria-haspopup="dialog" onClick={() => setLarge(shown.id)}>
                  {t('ciLarge')}
                </Button>
              </Actions>
            }
          >
            <Sheet key={shown.id} {...page} item={shown} />
          </Panel>
        </div>
      ) : (
        <>
          {list}
          <div className="ci-wide">{details}</div>
        </>
      )}
      {dialog}
      {shown && large === shown.id && (
        <InvoiceDialog key={large} {...page} item={shown} close={() => setLarge(undefined)} />
      )}
    </>
  )
}

function InvoiceDialog({
  item,
  close,
  ...page
}: OrganizationPage & { item: Invoice; close: () => void }) {
  const [reply, setReply] = useState<Label>()
  const { t } = page
  return (
    <Dialog
      dismissible
      title={item.number}
      close={close}
      closeLabel={t('close')}
      actions={<Actions {...page} item={item} report={setReply} />}
    >
      {reply && (
        <div className="ci-reply" role="status">
          <span>{t(reply)}</span>
          <Button onClick={() => setReply(undefined)}>{t('gotIt')}</Button>
        </div>
      )}
      <Sheet {...page} item={item} large />
    </Dialog>
  )
}

function useFile(page: OrganizationPage, item: Invoice) {
  const { api, scope } = useInvoices(page, 1, false)
  return useQuery({
    queryKey: ['invoice-file', ...scope, item.id],
    queryFn: ({ signal }) => api.file(item.id, signal),
    enabled: item.ready,
    // A written document never changes.
    staleTime: Infinity,
    retry: false,
  })
}

function Actions({
  item,
  children,
  report,
  ...page
}: OrganizationPage & { item: Invoice; children?: ReactNode; report?: (label: Label) => void }) {
  const { t, feed } = page
  const { api } = useInvoices(page, 1, false)
  const file = useFile(page, item)
  const [answer, setAnswer] = useState<Label>()
  const [busy, setBusy] = useState(false)
  const answerWith = report ?? setAnswer
  async function resend() {
    setBusy(true)
    try {
      const { result } = await api.command({ action: 'resend', id: item.id })
      answerWith(result === 'ok' ? 'ciResent' : 'ciResendWait')
    } catch (error) {
      answerWith(errorLabel(error))
    }
    setBusy(false)
  }
  return (
    <div className="actions">
      {children}
      {item.ready && (
        <Button
          icon="mail"
          disabled={busy}
          aria-label={t('ciResend')}
          title={t('ciResend')}
          onClick={() => {
            resend().catch(feed.fail)
          }}
        />
      )}
      <Button
        icon="download"
        disabled={!file.data}
        aria-label={t('ciLoad', { number: item.number })}
        onClick={() => file.data && downloadBlob(item.number + '.pdf', file.data)}
      >
        {t('ciPdf')}
      </Button>
      {answer && (
        <Dialog title={item.number} close={() => setAnswer(undefined)} closeLabel={t('close')}>
          <div className="stack">
            <p role="status">{t(answer)}</p>
            <div className="actions end">
              <Button variant="primary" onClick={() => setAnswer(undefined)}>
                {t('gotIt')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}

// The document itself. Browsers without a viewer, mostly on phones, get its key
// figures and the download above.
function Sheet({ item, large = false, ...page }: OrganizationPage & { item: Invoice; large?: boolean }) {
  const { t, locale } = page
  const { data, isError, error } = useFile(page, item)
  const frame = useCallback(
    (element: HTMLIFrameElement | null) => {
      if (!element || !data) return undefined
      const url = URL.createObjectURL(data)
      element.src = url + '#toolbar=0&navpanes=0&view=FitH'
      return () => URL.revokeObjectURL(url)
    },
    [data],
  )
  const className = 'ci-sheet' + (large ? ' ci-large' : '')
  if (!item.ready || isError)
    return (
      <div className={className}>
        <div className="stack">
          {isError ? (
            <Notice alert title={t(errorLabel(error))} />
          ) : (
            <Notice icon="clock" title={t('ciPending')} description={t('ciPendingText')} />
          )}
        </div>
      </div>
    )
  if (!data)
    return (
      <div className={className}>
        <Loading label={t('loading')} />
      </div>
    )
  if (navigator.pdfViewerEnabled)
    return (
      <div className={className}>
        <iframe ref={frame} title={t('ciPreview', { number: item.number })} />
      </div>
    )
  const euros = (cents: number) => euro(cents, locale)
  return (
    <div className={className}>
      <div className="stack">
        <dl className="pay-sum">
          <dt>{t('ciDocument')}</dt>
          <dd>{t(kinds[item.kind])}</dd>
          {item.parentNumber && (
            <>
              <dt>{t('ciBelongs')}</dt>
              <dd>{item.parentNumber}</dd>
            </>
          )}
          <dt>{t('ciIssued')}</dt>
          <dd>{issued(item, locale)}</dd>
          <dt>{t('ciNet')}</dt>
          <dd>{euros(item.netCents)}</dd>
          <dt>{t('ciTax')}</dt>
          <dd>{euros(item.taxCents)}</dd>
          <dt className="pay-total">{t('ciGross')}</dt>
          <dd className="pay-total">{euros(item.grossCents)}</dd>
        </dl>
        {item.test && <p className="sub">{t('ciTestDocument')}</p>}
        <p className="sub">{t('ciNoViewer')}</p>
      </div>
    </div>
  )
}

function Details({
  invoices: { profile, selling, items, block },
  edit,
  t,
  locale,
}: OrganizationPage & { invoices: InvoiceView; edit: () => void }) {
  const merchant = items.find((item) => !own(item))
  if (!selling && !profile && merchant && !own(merchant))
    return (
      <Panel title={t('ciDetails')}>
        <p className="ci-text sub">{t('ciMerchant', { provider: sourceNames[merchant.merchant] })}</p>
      </Panel>
    )
  const row = (label: Label, value: ReactNode) => (
    <div>
      <dt>{t(label)}</dt>
      <dd>{value}</dd>
    </div>
  )
  // Without any details the sentence below says it all.
  const refused = profile && selling && block
  return (
    <Panel
      title={t('ciDetails')}
      tools={
        <Button icon="edit" aria-haspopup="dialog" onClick={edit}>
          {t(profile ? 'ciChange' : 'ciEnter')}
        </Button>
      }
    >
      {profile ? (
        <>
          <dl className="ci-facts">
            {row(
              'ciCompany',
              <>
                {profile.name}
                <br />
                {profile.street}
                <br />
                {profile.postal} {profile.city}, {countryName(profile.country, locale)}
              </>,
            )}
            {row(
              'ciVat',
              profile.vatId ? (
                <>
                  {profile.vatId}
                  {profile.vatValid !== null && profile.vatCheckedAt !== null && (
                    <>
                      <br />
                      <span className={profile.vatValid ? 'ci-good' : 'ci-bad'}>
                        {t(profile.vatValid ? 'ciVatValid' : 'ciVatInvalid', {
                          date: displayDate(profile.vatCheckedAt, locale),
                        })}
                      </span>
                    </>
                  )}
                </>
              ) : (
                t('ciNone')
              ),
            )}
            {row('ciMailTo', profile.email ?? t('ciBuyer'))}
            {row('ciReferenceShort', profile.reference ?? t('ciNone'))}
          </dl>
          {refused && <p className="ci-text ci-bad">{blockText(refused, t, locale)}</p>}
        </>
      ) : (
        <p className="ci-text sub">{t('ciDetailsEmpty')}</p>
      )}
    </Panel>
  )
}

function EditDetails({
  invoices: { profile },
  document,
  close,
  ...page
}: OrganizationPage & { invoices: InvoiceView; document?: Invoice | undefined; close: () => void }) {
  const { t } = page
  const { api } = useInvoices(page, 1, false)
  const [again, setAgain] = useState(false)
  // Repeating a lost answer must not write a second document.
  const [requestId] = useState(() => crypto.randomUUID())
  return (
    <Dialog title={t('ciDetails')} close={close} closeLabel={t('close')}>
      <InvoiceDetailsForm
        {...page}
        profile={profile}
        submit="save"
        close={close}
        saved={async () => {
          if (again && document) {
            const { result } = await api.command({ action: 'amend', id: document.id, requestId })
            if (result !== 'ok') return 'ciAlsoRefused'
          }
          close()
          return undefined
        }}
      >
        {document && (
          <div className="pay-confirm">
            <Check
              label={t('ciAlso', { number: document.number })}
              note={t('ciAlsoNote')}
              checked={again}
              change={setAgain}
            />
          </div>
        )}
      </InvoiceDetailsForm>
    </Dialog>
  )
}
