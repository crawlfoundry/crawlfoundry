import { useState } from 'react'
import type { Funds } from '@crawlfoundry/contracts/funds'
import { Button, Dialog, Field, Notice } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import { dailyLimit, hundredths } from './billing-report-data.ts'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'

type Props = OrganizationPage & { funds: Funds }

export function LimitWarning({ funds, t, locale }: Props) {
  const current = dailyLimit(funds)
  if (!current?.warn) return null
  if (current.maximum === 0)
    return <Notice tone="amber" title={t('brZeroTitle')} description={t('brZeroNote')} />
  const amount = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(
    current.remaining / 100,
  )
  return current.remaining === 0 ? (
    <Notice tone="red" title={t('brBlocked')} description={t('brNext')} />
  ) : (
    <Notice tone="amber" title={t('brRemaining', { amount })} description={t('brNear')} />
  )
}

export function DailyLimit({ funds, view, change, t, locale, feed }: Props) {
  const current = dailyLimit(funds)
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Label>()
  if (view.organization.role !== 'owner') return null
  const title = t(current ? 'brLimitEdit' : 'brLimitCreate')
  const amount = hundredths(draft ?? '')
  const error =
    amount === null
      ? draft
        ? 'brInvalid'
        : undefined
      : current && amount < current.reserved + current.consumed
        ? 'brBelow'
        : problem
  function edit(value: string) {
    setDraft(value)
    setProblem(undefined)
  }
  async function save() {
    if (busy || amount === null || amount === current?.maximum || error) return
    setBusy(true)
    try {
      await change({ action: 'dailyLimit', maximumCents: amount })
      setDraft(undefined)
    } catch (e) {
      setProblem(e instanceof RequestError && e.code === 'limit_reached' ? 'brBelow' : errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  const close = () => {
    if (!busy) setDraft(undefined)
  }
  return (
    <>
      <Button
        onClick={() =>
          edit(current ? (current.maximum / 100).toLocaleString(locale, { useGrouping: false }) : '')
        }
      >
        {title}
      </Button>
      {draft !== undefined && (
        <Dialog title={title} close={close} closeLabel={t('close')}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              save().catch(feed.fail)
            }}
          >
            <p className="sub">{t('brLimitInfo')}</p>
            <Field
              type="text"
              label={t('brLimitAmount')}
              value={draft}
              change={edit}
              maxLength={11}
              disabled={busy}
            />
            <p className="sub">{t('brLimitZero')}</p>
            {error && <Notice alert title={t(error)} />}
            <div className="actions">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                type="submit"
                disabled={busy || amount === null || amount === current?.maximum || !!error}
              >
                {t('save')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}
