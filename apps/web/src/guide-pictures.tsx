import type { ReactNode } from 'react'
import { useSessionPage, useWords } from './context.ts'
import { Give } from './guide-say.tsx'

// A sheet of paper with what applies afterwards.
export function Sheet({
  title,
  note,
  plain = false,
  children,
}: {
  title: string
  note?: string
  // A question to pass on instead of a small preview.
  plain?: boolean
  children: ReactNode
}) {
  return (
    <div className={'guide-sheet' + (plain ? ' note' : '')} aria-hidden="true">
      {plain ? (
        <small>{title}</small>
      ) : (
        <header>
          <strong>{title}</strong>
          {note && <span>{note}</span>}
        </header>
      )}
      {children}
    </div>
  )
}

// What buyers see once a payment provider is on.
export function TopUpPicture({ live, note }: { live: boolean; note: string }) {
  const { t, locale } = useSessionPage()
  const euros = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  })
  return (
    <Sheet title={t('payTopUp')} note={t(live ? 'gdForCustomers' : 'gdForYou')}>
      <div className="guide-sums">
        {[10, 20, 50, 100].map((amount) => (
          <span key={amount} className={amount === 20 ? 'on' : undefined}>
            {euros.format(amount)}
          </span>
        ))}
      </div>
      <div className="guide-pay">
        <span>{note}</span>
        <b>{t('gdCheckout')}</b>
      </div>
    </Sheet>
  )
}

const card = '4242 4242 4242 4242'
// Both payment providers accept this number in their test accounts, and nowhere else.
export function TestCard() {
  const { t } = useSessionPage()
  return (
    <div className="guide-card">
      <span className="guide-chip" />
      <Give value={card} />
      <dl>
        <div>
          <dt>{t('gdCardEnds')}</dt>
          <dd>{t('gdCardEndsAny')}</dd>
        </div>
        <div>
          <dt>{t('gdCardCode')}</dt>
          <dd>{t('gdCardCodeAny')}</dd>
        </div>
      </dl>
    </div>
  )
}

// How an email of this installation looks to whoever gets it.
export function LetterPicture({
  from,
  subject,
  sent = false,
}: {
  from: string
  subject: string
  // The server took it over.
  sent?: boolean
}) {
  const { t } = useWords()
  return (
    <div className={'guide-sheet guide-letter' + (sent ? ' ok' : '')} aria-hidden="true">
      <header>
        <span>
          <span className="brand-mark" />
        </span>
        <div>
          <strong>Crawl Foundry</strong>
          <span>{from || '\u00a0'}</span>
        </div>
        {sent && <time>{t('gxMailJust')}</time>}
      </header>
      <strong>{subject}</strong>
      {!sent && (
        <>
          <u />
          <u />
          <u />
        </>
      )}
    </div>
  )
}
