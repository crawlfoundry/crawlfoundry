import { amountOf } from './order-money-data.ts'
import { useState } from 'react'
import { useStages } from './keyword-library-stages.ts'
import { Button, Check, Field, Segments, Select } from '@crawlfoundry/ui'
import {
  ClickCurrency,
  Intent,
  ListRules,
  Origin,
  PublicPage,
  type ListCondition,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { originLabel } from './keyword-library-data.ts'
import type { Translate } from './messages.ts'
import { Paged } from './paged.tsx'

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

export type RuleField = ListCondition['field']
export type DraftCondition = {
  key: number
  field: RuleField
  operator: string
  currency?: (typeof ClickCurrency.options)[number] | undefined
  text: string
  values: string[]
}
export type DraftRules = { match: ListRules['match']; conditions: DraftCondition[] }

// Fields with a number, a text or a set of choices. Operators without a value
// (missing, present, stale, fresh) need no input.
const numeric = new Set<RuleField>(['volume', 'difficulty', 'position', 'cpc'])
const choices = new Set<RuleField>(['intent', 'origin', 'status', 'tag'])
const bare = new Set(['yes', 'no', 'missing', 'present', 'stale', 'fresh'])
const start: Record<RuleField, [string, string, string[]]> = {
  question: ['yes', '', []],
  phrase: ['contains', '', []],
  volume: ['gte', '100', []],
  difficulty: ['lte', '40', []],
  position: ['lte', '10', []],
  intent: ['in', '', ['commercial', 'transactional']],
  origin: ['in', '', ['search_console']],
  status: ['in', '', ['backlog']],
  tag: ['in', '', []],
  cpc: ['gte', '1', []],
  topic: ['equals', '', []],
  data: ['missing', '', []],
}
let nextKey = 1
export function newDraftCondition(field: RuleField = 'volume'): DraftCondition {
  const [operator, text, values] = start[field]
  return { key: nextKey++, field, operator, text, values }
}
export function toDraftRules(rules: ListRules | null | undefined): DraftRules {
  if (!rules) return { match: 'all', conditions: [newDraftCondition('volume')] }
  return {
    match: rules.match,
    conditions: rules.conditions.map((c) => ({
      key: nextKey++,
      field: c.field,
      operator: c.operator,
      currency: 'currency' in c ? c.currency : undefined,
      text: 'value' in c ? (c.field === 'cpc' ? String(c.value / 100) : String(c.value)) : '',
      values: 'values' in c ? [...c.values] : [],
    })),
  }
}
export function compileDraftRules(draft: DraftRules): ListRules | null {
  const conditions = draft.conditions.map((row) => {
    const { field, operator } = row
    if (bare.has(operator)) return { field, operator }
    if (choices.has(field)) return { field, operator, values: row.values }
    const text = row.text.trim()
    if (field === 'cpc') {
      return {
        field,
        operator,
        ...(row.currency && { currency: row.currency }),
        value: amountOf(text) ?? -1,
      }
    }
    if (numeric.has(field)) return { field, operator, value: /^\d+$/.test(text) ? Number(text) : -1 }
    return { field, operator, value: text }
  })
  const parsed = ListRules.safeParse({ match: draft.match, conditions })
  return parsed.success ? parsed.data : null
}

function operatorsFor(field: RuleField, t: Translate): { value: string; label: string }[] {
  const sets = [
    { value: 'in', label: t('klOpIn') },
    { value: 'not_in', label: t('klOpNotIn') },
  ]
  const known = [
    { value: 'present', label: t('klOpPresent') },
    { value: 'missing', label: t('klOpMissing') },
  ]
  switch (field) {
    case 'question':
      return [
        { value: 'yes', label: t('klQuestionYes') },
        { value: 'no', label: t('klQuestionNo') },
      ]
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
        ...known,
      ]
    case 'cpc':
      return [{ value: 'gte', label: t('klOpGte') }, { value: 'lte', label: t('klOpLte') }, ...known]
    case 'position':
      return [
        { value: 'lte', label: t('klOpPosLte') },
        { value: 'gte', label: t('klOpPosGte') },
        { value: 'eq', label: t('klOpEquals') },
        { value: 'present', label: t('klOpPosPresent') },
        { value: 'missing', label: t('klOpPosMissing') },
      ]
    case 'intent':
      return [...sets, { value: 'missing', label: t('klOpMissing') }]
    case 'origin':
    case 'status':
    case 'tag':
      return sets
    case 'topic':
      return [
        { value: 'equals', label: t('klOpEquals') },
        { value: 'contains', label: t('klOpContains') },
        ...known,
      ]
    case 'data':
      return [
        { value: 'missing', label: t('klQualityMissing') },
        { value: 'stale', label: t('klQualityStale') },
        { value: 'fresh', label: t('klQualityFresh') },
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
  tags,
  disabled = false,
}: {
  value: DraftRules
  change: (next: DraftRules) => void
  tags: string[]
  disabled?: boolean
}) {
  const { t } = usePage()
  const stages = useStages()
  const [added, add] = useState<number>()
  const fieldOptions: { value: RuleField; label: string }[] = [
    { value: 'question', label: t('klQuestion') },
    { value: 'phrase', label: t('keyword') },
    { value: 'volume', label: t('klVolume') },
    { value: 'difficulty', label: t('kwDifficulty') },
    { value: 'position', label: t('kwPosition') },
    { value: 'cpc', label: t('klCpc') },
    { value: 'intent', label: t('klIntent') },
    { value: 'status', label: t('klStage') },
    { value: 'tag', label: t('klTag') },
    { value: 'topic', label: t('klTopic') },
    { value: 'data', label: t('klQuality') },
    { value: 'origin', label: t('krOrigin') },
  ]
  function options(field: RuleField): { value: string; label: string }[] {
    if (field === 'intent') return Intent.options.map((v) => ({ value: v, label: t(intentLabel[v]) }))
    if (field === 'origin') return Origin.options.map((v) => ({ value: v, label: t(originLabel(v)) }))
    if (field === 'status') return stages.options
    return tags.map((v) => ({ value: v, label: v }))
  }
  function patchRow(key: number, next: DraftCondition) {
    change({ ...value, conditions: value.conditions.map((c) => (c.key === key ? next : c)) })
  }
  return (
    <div className="kl-rules">
      <Segments
        label={t('klRuleMatchLabel')}
        value={value.match}
        change={(match) => change({ ...value, match })}
        options={[
          { value: 'all', label: t('klRuleMatchAll') },
          { value: 'any', label: t('klRuleMatchAny') },
        ]}
      />
      <Paged items={value.conditions} most={6} at={added}>
        {(shown) => (
          <div className="kl-rule-list">
            {shown.map((row) => {
              const valueless = bare.has(row.operator)
              const picks = !valueless && choices.has(row.field)
              return (
                <div key={row.key} className="kl-rule">
                  <Select
                    label={t('klRuleField')}
                    value={row.field}
                    options={fieldOptions}
                    change={(field) => patchRow(row.key, { ...newDraftCondition(field), key: row.key })}
                  />
                  <Select
                    label={t('klRuleOperator')}
                    value={row.operator}
                    options={operatorsFor(row.field, t)}
                    change={(operator) => patchRow(row.key, { ...row, operator })}
                  />
                  {!valueless && row.field === 'cpc' && (
                    <Select
                      label={t('kwCurrency')}
                      value={row.currency ?? ''}
                      options={[
                        { value: '', label: t('klQuickAll') },
                        ...ClickCurrency.options.map((value) => ({ value, label: value })),
                      ]}
                      change={(currency) =>
                        patchRow(row.key, { ...row, currency: ClickCurrency.safeParse(currency).data })
                      }
                    />
                  )}
                  {!valueless && !picks && (
                    <Field
                      type="text"
                      label={t('klRuleValue')}
                      value={row.text}
                      disabled={disabled}
                      maxLength={row.field === 'phrase' || row.field === 'topic' ? 180 : 12}
                      change={(text) => patchRow(row.key, { ...row, text })}
                    />
                  )}
                  {picks && (
                    <div className="kl-rule-picks" role="group" aria-label={t('klRuleValue')}>
                      <Paged items={options(row.field)} most={6}>
                        {(shown) =>
                          shown.map((option) => (
                            <Check
                              key={option.value}
                              label={option.label}
                              checked={row.values.includes(option.value)}
                              disabled={disabled}
                              change={(checked) =>
                                patchRow(row.key, {
                                  ...row,
                                  values: checked
                                    ? [...new Set([...row.values, option.value])]
                                    : row.values.filter((item) => item !== option.value),
                                })
                              }
                            />
                          ))
                        }
                      </Paged>
                      {options(row.field).length === 0 && <span className="sub">{t('klNoTags')}</span>}
                    </div>
                  )}
                  <Button
                    icon="close"
                    variant="ghost"
                    aria-label={t('klRuleRemove')}
                    disabled={disabled || value.conditions.length <= 1}
                    onClick={() =>
                      change({ ...value, conditions: value.conditions.filter((c) => c.key !== row.key) })
                    }
                  />
                </div>
              )
            })}
          </div>
        )}
      </Paged>
      <Button
        icon="plus"
        variant="ghost"
        disabled={disabled || value.conditions.length >= 20}
        onClick={() => {
          change({ ...value, conditions: [...value.conditions, newDraftCondition('phrase')] })
          add(value.conditions.length)
        }}
      >
        {t('klRuleAdd')}
      </Button>
    </div>
  )
}
