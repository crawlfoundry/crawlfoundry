import { useState } from 'react'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { MarketFields } from './keyword-dialogs.tsx'

export function MarketDialog({
  initial,
  close,
  apply,
}: {
  initial: Market
  close: () => void
  apply: (value: Market) => void
}) {
  const { t } = usePage()
  const [values, set] = useState(initial)
  const parsed = Market.safeParse(values)
  return (
    <Dialog title={t('dmSettings')} close={close} closeLabel={t('close')}>
      <div className="stack">
        <MarketFields
          value={values}
          change={(next) => set(next.market === values.market ? next : { ...next, location: null })}
        />
        {!parsed.success && <Notice tone="amber" title={t('invalid')} />}
        <div className="actions">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={!parsed.success}
            onClick={() => {
              if (parsed.success) apply(parsed.data)
            }}
          >
            {t('docContinue')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
