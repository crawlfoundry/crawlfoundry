import { useState } from 'react'
import { Button, ChoiceRows, Field } from '@crawlfoundry/ui'
import type { CompetitorSuggestion } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'

const shortList = 5

// The website to research: any typed domain, or one of the known competitors in
// the list below. Typing filters the list, a choice fills the field.
export function RivalPicker({
  value,
  change,
  rivals,
  disabled,
}: {
  value: string
  change: (domain: string) => void
  rivals: readonly CompetitorSuggestion[]
  disabled: boolean
}) {
  const { t, locale } = usePage()
  // Only typed text filters. After a choice the others stay in sight.
  const [typed, setTyped] = useState('')
  const [all, setAll] = useState(false)
  const chosen = value.trim().toLowerCase()
  const text = typed.trim().toLowerCase()
  const matches = rivals.filter((r) => r.domain.includes(text) || r.label?.toLowerCase().includes(text))
  const rows = all ? matches : matches.slice(0, shortList)
  const fact = ({ keywords, best }: CompetitorSuggestion) =>
    [
      ...(keywords ? [t('kdRivalSeen', { count: keywords })] : []),
      ...(keywords && best !== null
        ? [t('kdRivalBest', { position: best.toLocaleString(locale) })]
        : []),
    ].join(' · ')
  return (
    <div className="kd-rivals">
      <Field
        type="text"
        label={t('kdCompetitorDomain')}
        placeholder="example.com"
        maxLength={400}
        disabled={disabled}
        value={value}
        change={(next) => {
          change(next)
          setTyped(next)
        }}
      />
      {rows.length > 0 && (
        <ChoiceRows
          legend={t('kdKnownCompetitors')}
          disabled={disabled}
          value={chosen}
          change={(domain) => {
            change(domain)
            setTyped('')
          }}
          options={rows.map((r) => ({
            value: r.domain,
            title: r.domain,
            note: r.label && r.label.toLowerCase() !== r.domain ? r.label : undefined,
            fact: fact(r),
          }))}
        >
          {matches.length > rows.length && (
            <Button variant="link" onClick={() => setAll(true)}>
              {t('kdRivalsAll', { count: matches.length })}
            </Button>
          )}
        </ChoiceRows>
      )}
    </div>
  )
}
