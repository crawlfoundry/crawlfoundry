import type { ReactNode } from 'react'
import { Button, Field, Icon } from '@crawlfoundry/ui'
import { domainHelp, readDomainInput } from './domain-input.ts'
import type { Translate } from './messages.ts'
import './domain-field.css'

type Entry = { t: Translate; value: string; change: (value: string) => void }

// What the check in domain-input.ts read from the field. Every website field uses
// this answer. Inside a tool row it stays quiet until there is a question, or a
// reason the attempt failed (`tried`).
export function DomainAnswer({
  t,
  value,
  change,
  row = false,
  tried = false,
}: Entry & { row?: boolean; tried?: boolean }) {
  const input = readDomainInput(value)
  if (row && (input.kind === 'domain' || (input.kind === 'help' && !tried))) return null
  if (input.kind === 'help')
    return (
      <p className="sub domain-help" role="status">
        {t(domainHelp[input.reason])}
      </p>
    )
  return (
    <div className="domain-found" role="status">
      <Icon name="globe" />
      {input.kind === 'ask' ? (
        <Button variant="link" onClick={() => change(input.domain)}>
          {t('diAsk', { domain: input.domain })}
        </Button>
      ) : (
        <strong>
          <bdi>{input.domain}</bdi>
        </strong>
      )}
    </div>
  )
}

// `children` replaces the answer when the page knows more about the website.
export function DomainField({
  label,
  disabled = false,
  children,
  ...entry
}: Entry & { label?: string; disabled?: boolean; children?: ReactNode }) {
  const { t, value, change } = entry
  return (
    <div className="stack compact">
      <Field
        type="text"
        label={label ?? t('diAddress')}
        placeholder={t('diPlaceholder')}
        value={value}
        change={change}
        disabled={disabled}
        maxLength={2048}
        autoComplete="off"
      />
      {children ?? <DomainAnswer {...entry} />}
    </div>
  )
}
