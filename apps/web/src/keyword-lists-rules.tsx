import { Button, Check, Field, Segments, Select } from '@crawlfoundry/ui'
import {
  Intent,
  ListRules,
  Origin,
  PublicPage,
  normalize,
  type ListCondition,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { originLabel, type Entry } from './keyword-library-data.ts'
import type { Translate } from './messages.ts'

export function parseTargetPageInput(
  raw: string,
  domain: string,
): { ok: true; value: string | null } | { ok: false } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: null }
  const candidate = trimmed.startsWith('/') ? `https://${domain}${trimmed}` : trimmed
  const parsed = PublicPage.safeParse(candidate)
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false }
}

function matchNumeric(
  actual: number | null | undefined,
  c: { operator: 'gte' | 'lte' | 'eq'; value: number } | { operator: 'missing' | 'present' },
): boolean {
  switch (c.operator) {
    case 'missing':
      return actual == null
    case 'present':
      return actual != null
    case 'gte':
      return actual != null && actual >= c.value
    case 'lte':
      return actual != null && actual <= c.value
    case 'eq':
      return actual != null && actual === c.value
  }
}

export function matchesCondition(entry: Entry, c: ListCondition): boolean {
  switch (c.field) {
    case 'phrase': {
      const hay = normalize(entry.phrase)
      const needle = normalize(c.value)
      if (c.operator === 'contains') return hay.includes(needle)
      if (c.operator === 'not_contains') return !hay.includes(needle)
      return hay === needle
    }
    case 'volume':
      return matchNumeric(entry.metrics?.volume, c)
    case 'difficulty':
      return matchNumeric(entry.metrics?.difficulty, c)
    case 'position':
      return matchNumeric(entry.position, c)
    case 'intent': {
      const intent = entry.metrics?.intent ?? null
      if (c.operator === 'missing') return intent === null
      if (c.operator === 'in') return intent !== null && c.values.includes(intent)
      return intent === null || !c.values.includes(intent)
    }
    case 'origin': {
      const source = entry.saved?.source
      if (!source) return c.operator === 'not_in'
      return c.operator === 'in' ? c.values.includes(source) : !c.values.includes(source)
    }
  }
}

export function matchesRules(entry: Entry, rules: ListRules): boolean {
  return rules.match === 'all'
    ? rules.conditions.every((c) => matchesCondition(entry, c))
    : rules.conditions.some((c) => matchesCondition(entry, c))
}

export type RuleField = ListCondition['field']
export type DraftCondition = {
  key: number
  field: RuleField
  operator: string
  text: string
  intents: Intent[]
  origins: Origin[]
}
export type DraftRules = {
  match: ListRules['match']
  conditions: DraftCondition[]
}

let nextKey = 1
export function newDraftCondition(field: RuleField = 'volume'): DraftCondition {
  const key = nextKey++
  switch (field) {
    case 'phrase':
      return { key, field, operator: 'contains', text: '', intents: ['commercial'], origins: ['manual'] }
    case 'volume':
      return { key, field, operator: 'gte', text: '100', intents: ['commercial'], origins: ['manual'] }
    case 'difficulty':
      return { key, field, operator: 'lte', text: '40', intents: ['commercial'], origins: ['manual'] }
    case 'position':
      return { key, field, operator: 'lte', text: '10', intents: ['commercial'], origins: ['manual'] }
    case 'intent':
      return {
        key,
        field,
        operator: 'in',
        text: '',
        intents: ['commercial', 'transactional'],
        origins: ['manual'],
      }
    case 'origin':
      return { key, field, operator: 'in', text: '', intents: ['commercial'], origins: ['search_console'] }
  }
}

export function toDraftRules(rules: ListRules | null | undefined): DraftRules {
  if (!rules) return { match: 'all', conditions: [newDraftCondition('volume')] }
  return {
    match: rules.match,
    conditions: rules.conditions.map((c) => {
      const key = nextKey++
      switch (c.field) {
        case 'phrase':
          return {
            key,
            field: 'phrase',
            operator: c.operator,
            text: c.value,
            intents: ['commercial'],
            origins: ['manual'],
          }
        case 'volume':
        case 'difficulty':
        case 'position':
          return {
            key,
            field: c.field,
            operator: c.operator,
            text: 'value' in c ? String(c.value) : '',
            intents: ['commercial'],
            origins: ['manual'],
          }
        case 'intent':
          return {
            key,
            field: 'intent',
            operator: c.operator,
            text: '',
            intents: c.operator === 'missing' ? ['commercial'] : [...c.values],
            origins: ['manual'],
          }
        case 'origin':
          return {
            key,
            field: 'origin',
            operator: c.operator,
            text: '',
            intents: ['commercial'],
            origins: [...c.values],
          }
      }
    }),
  }
}

export function compileDraftRules(draft: DraftRules): ListRules | null {
  const conditions: unknown[] = []
  for (const row of draft.conditions) {
    switch (row.field) {
      case 'phrase':
        conditions.push({ field: 'phrase', operator: row.operator, value: row.text })
        break
      case 'volume':
      case 'difficulty':
      case 'position':
        if (row.operator === 'missing' || row.operator === 'present') {
          conditions.push({ field: row.field, operator: row.operator })
        } else {
          if (!/^\d+$/.test(row.text.trim())) return null
          conditions.push({
            field: row.field,
            operator: row.operator,
            value: Number(row.text.trim()),
          })
        }
        break
      case 'intent':
        conditions.push(
          row.operator === 'missing'
            ? { field: 'intent', operator: 'missing' }
            : { field: 'intent', operator: row.operator, values: row.intents },
        )
        break
      case 'origin':
        conditions.push({ field: 'origin', operator: row.operator, values: row.origins })
        break
    }
  }
  const parsed = ListRules.safeParse({ match: draft.match, conditions })
  return parsed.success ? parsed.data : null
}

function operatorsFor(field: RuleField, t: Translate): { value: string; label: string }[] {
  switch (field) {
    case 'phrase':
      return [
        { value: 'contains', label: t('klOpContains') },
        { value: 'not_contains', label: t('klOpNotContains') },
        { value: 'equals', label: t('klOpEquals') },
      ]
    case 'volume':
    case 'difficulty':
      return [
        { value: 'gte', label: t('klOpGte') },
        { value: 'lte', label: t('klOpLte') },
        { value: 'eq', label: t('klOpEquals') },
        { value: 'present', label: t('klOpPresent') },
        { value: 'missing', label: t('klOpMissing') },
      ]
    case 'position':
      return [
        { value: 'lte', label: t('klOpPosLte') },
        { value: 'gte', label: t('klOpPosGte') },
        { value: 'eq', label: t('klOpEquals') },
        { value: 'present', label: t('klOpPosPresent') },
        { value: 'missing', label: t('klOpPosMissing') },
      ]
    case 'intent':
      return [
        { value: 'in', label: t('klOpIn') },
        { value: 'not_in', label: t('klOpNotIn') },
        { value: 'missing', label: t('klOpMissing') },
      ]
    case 'origin':
      return [
        { value: 'in', label: t('klOpIn') },
        { value: 'not_in', label: t('klOpNotIn') },
      ]
  }
}

const intentLabel = {
  informational: 'klInfo',
  navigational: 'klBrand',
  commercial: 'kwIntentCommercial',
  transactional: 'kwIntentTransactional',
} as const satisfies Record<Intent, Parameters<Translate>[0]>

export function RuleBuilder({
  value,
  change,
  disabled = false,
}: {
  value: DraftRules
  change: (next: DraftRules) => void
  disabled?: boolean
}) {
  const { t } = usePage()
  const fieldOptions: { value: RuleField; label: string }[] = [
    { value: 'phrase', label: t('keyword') },
    { value: 'volume', label: t('klVolume') },
    { value: 'difficulty', label: t('kwDifficulty') },
    { value: 'position', label: t('kwPosition') },
    { value: 'intent', label: t('klIntent') },
    { value: 'origin', label: t('krOrigin') },
  ]
  function patchRow(key: number, next: DraftCondition) {
    change({
      ...value,
      conditions: value.conditions.map((c) => (c.key === key ? next : c)),
    })
  }
  return (
    <div className="stack">
      <div className="feature-row split">
        <span className="sub">{t('klRules')}</span>
        <Segments
          label={t('klRuleMatchLabel')}
          value={value.match}
          change={(match) => change({ ...value, match })}
          options={[
            { value: 'all', label: t('klRuleMatchAll') },
            { value: 'any', label: t('klRuleMatchAny') },
          ]}
        />
      </div>
      {value.conditions.map((row) => {
        const operators = operatorsFor(row.field, t)
        const needsText =
          row.field === 'phrase' ||
          ((row.field === 'volume' || row.field === 'difficulty' || row.field === 'position') &&
            row.operator !== 'missing' &&
            row.operator !== 'present')
        const needsIntent = row.field === 'intent' && row.operator !== 'missing'
        const needsOrigin = row.field === 'origin'
        return (
          <div key={row.key} className="feature-inset stack">
            <div className="feature-row">
              <div className="grow">
                <Select
                  label={t('klRuleField')}
                  value={row.field}
                  options={fieldOptions}
                  change={(nextField) => {
                    const fresh = newDraftCondition(nextField)
                    patchRow(row.key, { ...fresh, key: row.key })
                  }}
                />
              </div>
              <div className="grow">
                <Select
                  label={t('klRuleOperator')}
                  value={row.operator}
                  options={operators}
                  change={(operator) => patchRow(row.key, { ...row, operator })}
                />
              </div>
              <Button
                icon="close"
                variant="ghost"
                aria-label={t('klRuleRemove')}
                disabled={disabled || value.conditions.length <= 1}
                onClick={() =>
                  change({
                    ...value,
                    conditions: value.conditions.filter((c) => c.key !== row.key),
                  })
                }
              />
            </div>
            {needsText && (
              <Field
                type="text"
                label={t('klRuleValue')}
                value={row.text}
                disabled={disabled}
                maxLength={row.field === 'phrase' ? 180 : 12}
                change={(text) => patchRow(row.key, { ...row, text })}
              />
            )}
            {needsIntent && (
              <div className="feature-row" role="group" aria-label={t('klIntent')}>
                {Intent.options.map((intent) => (
                  <Check
                    key={intent}
                    label={t(intentLabel[intent])}
                    checked={row.intents.includes(intent)}
                    disabled={disabled}
                    change={(checked) =>
                      patchRow(row.key, {
                        ...row,
                        intents: checked
                          ? [...new Set([...row.intents, intent])]
                          : row.intents.filter((item) => item !== intent),
                      })
                    }
                  />
                ))}
              </div>
            )}
            {needsOrigin && (
              <div className="feature-row" role="group" aria-label={t('krOrigin')}>
                {Origin.options.map((origin) => (
                  <Check
                    key={origin}
                    label={t(originLabel(origin))}
                    checked={row.origins.includes(origin)}
                    disabled={disabled}
                    change={(checked) =>
                      patchRow(row.key, {
                        ...row,
                        origins: checked
                          ? [...new Set([...row.origins, origin])]
                          : row.origins.filter((item) => item !== origin),
                      })
                    }
                  />
                ))}
              </div>
            )}
          </div>
        )
      })}
      <div className="feature-row">
        <Button
          icon="plus"
          variant="ghost"
          disabled={disabled || value.conditions.length >= 20}
          onClick={() =>
            change({
              ...value,
              conditions: [...value.conditions, newDraftCondition('phrase')],
            })
          }
        >
          {t('klRuleAdd')}
        </Button>
      </div>
    </div>
  )
}
