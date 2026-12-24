import { SuggestField } from '@crawlfoundry/ui'
import { ownSites, type KnownSite } from './brand-input.ts'
import { useSessionPage } from './context.ts'

// A field for any website that offers the person's own ones first.
export function SiteField({
  label,
  placeholder,
  value,
  change,
  sites,
}: {
  label: string
  placeholder: string
  value: string
  change: (value: string) => void
  sites: readonly KnownSite[]
}) {
  const { t } = useSessionPage()
  const suggestions = ownSites(value, sites)
  return (
    <SuggestField
      label={label}
      placeholder={placeholder}
      value={value}
      change={change}
      pick={change}
      suggestions={suggestions}
      {...(suggestions.length && { note: t('tlOwnSites') })}
    />
  )
}
