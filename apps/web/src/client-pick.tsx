import { Button, Field, Select } from '@crawlfoundry/ui'
import { customerLabels, type Customer } from './customers-data.ts'
import type { Translate } from './messages.ts'

// A client by its id, a new one by its name, an own website as an empty text.
// Undefined while nothing is chosen yet.
export type ClientChoice = string | { name: string }
export const isChosen = (choice: ClientChoice | undefined): choice is ClientChoice =>
  typeof choice === 'object' ? !!choice.name.trim() : choice !== undefined

// One function for every render, so it runs once when the field appears.
const focusName = (row: HTMLDivElement | null) => {
  row?.querySelector('input')?.focus()
}
const open = '?'
const fresh = '+'

export function ClientPick({
  t,
  clients,
  value,
  change,
  disabled = false,
}: {
  t: Translate
  clients: Customer[]
  value: ClientChoice | undefined
  change: (choice: ClientChoice | undefined) => void
  disabled?: boolean
}) {
  const label = customerLabels(clients)
  if (typeof value === 'object')
    return (
      <div className="field client-pick">
        {/* The choice before it is gone, so the cursor moves into the name. */}
        <div className="client-new" ref={focusName}>
          <Field
            type="text"
            label={t('clNewName')}
            value={value.name}
            change={(name) => change({ name })}
            maxLength={120}
            disabled={disabled}
            autoComplete="off"
          />
          <Button
            variant="ghost"
            icon="close"
            disabled={disabled}
            aria-label={t(clients.length ? 'clChooseOther' : 'clNone')}
            title={t(clients.length ? 'clChooseOther' : 'clNone')}
            onClick={() => change(clients.length ? undefined : '')}
          />
        </div>
        <span className="sub">{t('clHelp')}</span>
      </div>
    )
  return (
    <div className="field client-pick">
      {t('siteCustomer')}
      <Select
        label={t('siteCustomer')}
        value={value ?? open}
        disabled={disabled}
        change={(next) => change(next === fresh ? { name: '' } : next === open ? undefined : next)}
        options={[
          ...(value === undefined ? [{ value: open, label: t('clChoose') }] : []),
          ...clients.map((client) => ({ value: client.id, label: label(client) })),
          { value: fresh, label: t('clNew') },
          { value: '', label: t('clNone') },
        ]}
      />
      <span className="sub">{t('clHelp')}</span>
    </div>
  )
}
