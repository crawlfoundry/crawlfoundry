import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { useSessionPage } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { euro } from './order-money.tsx'
import type { Locale, Translate } from './messages.ts'

// What stopping cost. charged stays null when no stopped order had a price.
export function settlement(list: readonly Cancellation[]) {
  const priced = list.filter((c) => c.chargedCents !== null)
  return {
    charged: priced.length ? priced.reduce((sum, c) => sum + (c.chargedCents ?? 0), 0) : null,
    released: list.reduce((sum, c) => sum + c.releasedCents, 0),
  }
}

// The request reached the supplier before the stop: it finishes on its own.
export const alreadySent = (e: unknown) =>
  e instanceof RequestError && e.code === 'conflict' && e.reason === 'already_sent'

// One line with the settlement of stopped orders, undefined while none stopped.
export function stoppedText(list: readonly Cancellation[] | undefined, t: Translate, locale: Locale) {
  if (!list?.some((c) => c.cancelled)) return undefined
  const { charged, released } = settlement(list)
  if (charged === 0) return t('esStoppedFree')
  if (charged === null) return t('esStopped')
  return t('esStoppedCharged', { charged: euro(charged, locale), released: euro(released, locale) })
}

// Stops one running paid order while the server allows it and then shows what
// it cost. done refreshes the owner, which then reports the cancelled state.
export function CancelOrder({
  allowed,
  cancel,
  done,
}: {
  allowed: boolean
  cancel: () => Promise<Cancellation>
  done: () => void
}) {
  const { t, locale } = useSessionPage()
  const [result, setResult] = useState<Cancellation>()
  const [failure, setFailure] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const text = sent ? t('esAlreadySent') : stoppedText(result && [result], t, locale)
  if (text)
    return (
      <p className="sub" role="status">
        {text}
      </p>
    )
  if (!allowed) return null
  return (
    <div className="feature-row">
      <Button
        variant="link"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setFailure(undefined)
          cancel()
            .then(
              (value) => {
                setResult(value)
                done()
              },
              (e: unknown) => {
                // Not a failure: the status reloads and shows the delivery.
                if (!alreadySent(e)) return setFailure(e)
                setSent(true)
                done()
              },
            )
            .finally(() => setBusy(false))
        }}
      >
        {t('esStopOrder')}
      </Button>
      {failure !== undefined && (
        <span className="sub" role="alert">
          {t(errorLabel(failure))}
        </span>
      )}
    </div>
  )
}
