import { Field, Notice } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

export function validRows(value: string, max: number) {
  return value === '' || (/^[1-9]\d*$/.test(value) && Number(value) <= max)
}

export function MarketRows({
  max,
  value,
  change,
  disabled,
}: {
  max: number
  value: string
  change: (next: string) => void
  disabled: boolean
}) {
  const { t } = usePage()
  return (
    <>
      <Field
        type="text"
        inputMode="numeric"
        optional
        label={t('dsRows')}
        value={value}
        placeholder={String(max)}
        change={change}
        disabled={disabled}
      />
      {!validRows(value, max) && <Notice tone="amber" alert title={t('dsRowsInvalid', { max })} />}
    </>
  )
}
