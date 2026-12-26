import { useId, useState, type ReactNode } from 'react'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { Check, ChoiceCard, Field, Segments, Select } from '@crawlfoundry/ui'
import { Cents } from '@crawlfoundry/contracts/access'
import { budgetWording, usualBudget, type PurchasePayer } from '@crawlfoundry/contracts/agent/budgets'
import { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { limitText, parseCents } from './connect-parts.tsx'
import type { Shell } from './context.ts'
import type { Translate } from './messages.ts'
import {
  areaChoices,
  changedAreas,
  groupsOf,
  levels,
  moneyFits,
  withBudget,
  withLevel,
  withOwnBudget,
  type AreaRight,
  type Choice,
  type Lifetime,
  type Money,
} from './program-choice.ts'
import type { Customer } from './program-guide.ts'

export const longest = (texts: readonly string[]) =>
  texts.reduce((most, text) => (text.length > most.length ? text : most), '')

export type RightsProps = {
  choice: Choice
  set: (choice: Choice) => void
  // The program as the person knows it.
  name: string
  // Every website of the client, the chosen ones included.
  sites: Customer['sites']
  // Whether this installation lets programs buy.
  canBuy: boolean
  shell: Pick<Shell, 't' | 'locale'>
}

// Three levels, each with what it means. Exceptions in areas are counted beside them.
export function Levels({ choice, set, name, canBuy, shell: { t } }: RightsProps) {
  const group = useId()
  return (
    <div className="va-levels" role="radiogroup" aria-label={t('vaMay', { program: name })}>
      {levels.map((level) => {
        const locked = level === 'buy' && !canBuy
        return (
          <ChoiceCard
            key={level}
            name={group}
            title={t(`vaLevel_${level}`)}
            description={t(locked ? 'vaBuyLocked' : `vaLevelText_${level}`, { program: name })}
            disabled={locked}
            checked={choice.level === level}
            change={() => set(withLevel(choice, level))}
          />
        )
      })}
    </div>
  )
}

export const budgetSteps = [0, 1000, 2000, 5000] as const
// The budget as one row: the usual amounts and beside them always the field for another.
export function BudgetChoice({ choice, set, shell: { t, locale } }: RightsProps) {
  const now = choice.budget?.perPeriodCents ?? 0
  const step = budgetSteps.some((cents) => cents === now) && (now > 0 || !choice.budget)
  const [typed, type] = useState<string>()
  const own = typed !== undefined && parseCents(typed) === now ? typed : String(now / 100)
  return (
    <div className="va-budget">
      <Segments
        label={t('vaBudget')}
        value={step ? String(now) : ''}
        options={budgetSteps.map((cents) => ({
          value: String(cents),
          label: limitText(cents, locale),
        }))}
        change={(value) => {
          type(undefined)
          set(withBudget(choice, Number(value)))
        }}
      />
      <Field
        type="text"
        inputMode="decimal"
        autoComplete="off"
        maxLength={8}
        optional
        label={t('vaOtherAmountLabel')}
        placeholder={t('vaOtherAmount')}
        value={step && typed === undefined ? '' : own}
        change={(value) => {
          type(value)
          set(withOwnBudget(choice, parseCents(value)))
        }}
      />
    </div>
  )
}

type Paying = Pick<PurchasePayer, 'payer' | 'payerName'>
// What applies to money: the same words, or why nothing is bought on its own.
export function agreement(
  { choice, name, canBuy, shell: { t, locale } }: RightsProps,
  payer: Paying | undefined,
) {
  if (!canBuy || !payer) return t('vaBuyLocked')
  if (!choice.budget)
    return t(choice.level === 'view' ? 'vaBuysNothing' : 'vaBuysAsk', { program: name })
  if (!moneyFits(choice.budget))
    return t(choice.budget.perPeriodCents ? 'vaMoneyOrder' : 'vaAmountMissing')
  const groups = groupsOf(choice)
  return groups.length
    ? budgetWording({ ...choice.budget, groups }, payer.payer, payer.payerName, locale)
    : t('vaNoGroups')
}
// Whoever pays, so another client or contract needs no more room.
export const longestAgreement = (
  { name, shell: { t, locale } }: RightsProps,
  payerNames: readonly string[],
) =>
  longest([
    t('vaBuysAsk', { program: name }),
    t('vaBuyLocked'),
    ...payerNames.flatMap((payerName) =>
      Payer.options.map((payer) => budgetWording(usualBudget, payer, payerName, locale)),
    ),
  ])

function Amount({
  label,
  cents,
  change,
  disabled,
}: {
  label: string
  cents: number
  change: (cents: number) => void
  disabled: boolean
}) {
  const [text, setText] = useState<string>()
  return (
    <Field
      type="text"
      label={label}
      disabled={disabled}
      value={text !== undefined && parseCents(text) === cents ? text : String(cents / 100)}
      change={(value) => {
        setText(value)
        change(parseCents(value))
      }}
    />
  )
}
const amounts = [
  ['perPurchaseCents', 'vaPerPurchase'],
  ['perPeriodCents', 'vaPerPeriod'],
  ['totalCents', 'vaTotal'],
] as const satisfies readonly (readonly [keyof Money, string])[]
function MoneyTerms({ choice, set, shell: { t } }: RightsProps) {
  const { budget } = choice
  const change = (next: Partial<Money>) => budget && set({ ...choice, budget: { ...budget, ...next } })
  return (
    <div className="va-money">
      {amounts.map(([key, label]) => (
        <Amount
          key={key}
          label={t(label) + ' (€)'}
          cents={budget?.[key] ?? 0}
          disabled={!budget}
          change={(cents) => change({ [key]: Cents.parse(cents) })}
        />
      ))}
      <div className="field">
        <span>{t('vaDays')}</span>
        <Select
          label={t('vaDays')}
          disabled={!budget}
          value={String(budget?.days ?? 90)}
          options={[...new Set([30, 60, 90, budget?.days ?? 90])]
            .sort((a, b) => a - b)
            .map((days) => ({ value: String(days), label: t('vaDaysOption', { days }) }))}
          change={(days) => change({ days: Number(days) })}
        />
      </div>
      {!moneyFits(budget) && (
        <p className="state-text red va-money-wrong" role="alert">
          {t('vaMoneyOrder')}
        </p>
      )}
    </div>
  )
}

const ends = ['', '30', '90', '365'] as const satisfies readonly Lifetime[]
export const areaList = (t: Translate, areas: AgentArea[]) => areas.map((area) => t(`vaArea_${area}`))
type Section = { id: string; title: string; about: string; now: string; body: ReactNode }
// Everything beyond level and budget. A stored connection keeps its end.
export function fineSections(props: RightsProps & { withEnd: boolean; withBudget: boolean }): Section[] {
  const { choice, set, name, sites } = props
  const { t, locale } = props.shell
  const changed = changedAreas(choice).length
  const right = (area: AgentArea) => ({
    label: t(`vaArea_${area}`),
    value: choice.areas[area],
    options: areaChoices(area).map((value) => ({ value, label: t(`vaRight_${value}`) })),
    change: (value: AreaRight) => set({ ...choice, areas: { ...choice.areas, [area]: value } }),
  })
  return [
    {
      id: 'sites',
      title: t('vaFineSites'),
      about: t(sites.length > 1 ? 'vaFineSitesText' : 'vaFineSitesNone'),
      now: t('vaFineSitesNow', { count: choice.sites.length - 1 }),
      body: (
        <div className="va-checks">
          {sites.map(({ id, domain }) => (
            <Check
              key={id}
              label={domain}
              checked={choice.sites.includes(id)}
              // One website always stays.
              disabled={choice.sites.length === 1 && choice.sites[0] === id}
              change={(on) =>
                set({
                  ...choice,
                  sites: on ? [...choice.sites, id] : choice.sites.filter((x) => x !== id),
                })
              }
            />
          ))}
        </div>
      ),
    },
    {
      id: 'areas',
      title: t('vaFineAreas'),
      about: t('vaFineAreasText', { program: name }),
      now: changed ? t('vaCustom') : t(choice.level === 'view' ? 'vaRight_read' : 'vaRight_write'),
      body: (
        <div className="va-areas">
          {AgentArea.options.map((area) => (
            <div key={area}>
              <span>{t(`vaArea_${area}`)}</span>
              <Segments {...right(area)} />
            </div>
          ))}
        </div>
      ),
    },
    {
      id: 'trash',
      title: t('vaFineTrash'),
      about: t('vaFineTrashText'),
      now: t(choice.trash ? 'vaFineTrashOn' : 'vaFineTrashOff'),
      body: (
        <div className="va-checks">
          <Check
            label={t('vaFineTrashCheck')}
            disabled={!Object.values(choice.areas).includes('write')}
            checked={choice.trash}
            change={(trash) => set({ ...choice, trash })}
          />
        </div>
      ),
    },
    ...(props.withBudget
      ? [
          {
            id: 'money',
            title: t('vaFineMoney'),
            about: t(choice.budget ? 'vaFineMoneyText' : 'vaFineMoneyNone'),
            now: choice.budget ? limitText(choice.budget.perPurchaseCents, locale) : '',
            body: <MoneyTerms {...props} />,
          },
        ]
      : []),
    ...(props.withEnd
      ? [
          {
            id: 'end',
            title: t('vaFineEnd'),
            about: t('vaFineEndText'),
            now: t(`vaEnd_${choice.end}`),
            body: (
              <Select
                label={t('vaFineEnd')}
                value={choice.end}
                options={ends.map((value) => ({ value, label: t(`vaEnd_${value}`) }))}
                change={(end) => set({ ...choice, end })}
              />
            ),
          },
        ]
      : []),
  ]
}
