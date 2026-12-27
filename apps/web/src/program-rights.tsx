import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { Button, Check, Dialog, Field, Icon, Segments, Select } from '@crawlfoundry/ui'
import { Cents } from '@crawlfoundry/contracts/access'
import { budgetWording, usualBudget, type PurchasePayer } from '@crawlfoundry/contracts/agent/budgets'
import { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { limitText, parseCents } from './connect-parts.tsx'
import type { Shell } from './context.ts'
import type { Translate } from './messages.ts'
import {
  areaChoices,
  changeCount,
  groupsOf,
  moneyFits,
  withBudget,
  withLevel,
  withOwnBudget,
  type AreaRight,
  type Choice,
  type Lifetime,
  type Money,
} from './program-choice.ts'

// Text that changes with a choice keeps the room of its longest version, so nothing around
// it moves. The spare text is painted by CSS and exists for nobody else.
export function Steady({ spare, children }: { spare: string; children: string }) {
  return (
    <span className="va-steady" data-spare={spare}>
      <span>{children}</span>
    </span>
  )
}
export const longest = (texts: readonly string[]) =>
  texts.reduce((most, text) => (text.length > most.length ? text : most), '')

export type RightsProps = {
  choice: Choice
  set: (choice: Choice) => void
  // The program as the person knows it.
  name: string
  // Whether this installation lets programs buy.
  canBuy: boolean
  shell: Pick<Shell, 't' | 'locale'>
}

// A named group of controls. Its explanation shows at the name.
export const Block = ({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) => (
  <div className="va-block">
    <span className={'va-label' + (hint ? ' va-hint' : '')} title={hint} tabIndex={hint ? 0 : undefined}>
      {title}
    </span>
    {children}
  </div>
)

// Read or also write, and how much money. Everything finer stands behind one row.
export function RightsFields(props: RightsProps) {
  const { choice, set, name, canBuy } = props
  const { t } = props.shell
  const writes = choice.level !== 'view'
  return (
    <>
      <Block title={t('vaMayColumn')} hint={t(writes ? 'vaHintWrite' : 'vaHintRead', { program: name })}>
        <Segments
          label={t('vaMay', { program: name })}
          value={writes ? 'work' : 'view'}
          options={(['view', 'work'] as const).map((value) => ({ value, label: t(`vaMay_${value}`) }))}
          change={(value) => {
            if ((value === 'work') !== writes) set(withLevel(choice, value))
          }}
        />
      </Block>
      <Block
        title={t('vaBudgetLabel')}
        hint={t(canBuy ? 'vaHintBudget' : 'vaBuyLocked', { program: name })}
      >
        <BudgetChoice {...props} />
      </Block>
    </>
  )
}

const budgetSteps = [0, 1000, 2000, 5000] as const
// The budget as one row: the usual amounts and beside them always the field for another.
function BudgetChoice({ choice, set, canBuy, shell: { t, locale } }: RightsProps) {
  const off = !canBuy || choice.level === 'view'
  const now = choice.budget?.perPeriodCents ?? 0
  const step = budgetSteps.some((cents) => cents === now) && (now > 0 || !choice.budget)
  const [typed, type] = useState<string>()
  const own = typed !== undefined && parseCents(typed) === now ? typed : String(now / 100)
  return (
    <fieldset className="va-budget" disabled={off}>
      <Segments
        label={t('vaBudget')}
        value={step && (now > 0 || choice.buys) && !off ? String(now) : ''}
        options={budgetSteps.map((cents) => ({
          value: String(cents),
          label: cents ? limitText(cents, locale) : t('vaAsks'),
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
        placeholder={t('vaAmount')}
        value={step && typed === undefined ? '' : own}
        change={(value) => {
          type(value)
          set(withOwnBudget(choice, parseCents(value)))
        }}
      />
    </fieldset>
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
    return t(choice.level === 'view' || !choice.buys ? 'vaBuysNothing' : 'vaBuysAsk', { program: name })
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
export const Agreement = ({
  payer,
  names,
  text,
  ...rights
}: RightsProps & { payer: Paying | undefined; names: readonly string[]; text?: string }) => (
  <p className="sub va-words">
    <Steady spare={longestAgreement(rights, names)}>{text ?? agreement(rights, payer)}</Steady>
  </p>
)
export const rightsFit = (choice: Choice) =>
  moneyFits(choice.budget) && (!choice.budget || groupsOf(choice).length > 0)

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

const ends = ['30', '90', '365', ''] as const satisfies readonly Lifetime[]
export const lifetimeOf = (end: Lifetime) => (end === '' ? null : (Number(end) as 30 | 90 | 365))
// How long a key or a connection lives.
export const EndChoice = ({
  choice,
  set,
  shell: { t },
}: Pick<RightsProps, 'choice' | 'set' | 'shell'>) => (
  <Segments
    label={t('vaEnds')}
    value={choice.end}
    options={ends.map((value) => ({ value, label: t(`vaEnd_${value}`) }))}
    change={(end) => set({ ...choice, end })}
  />
)

export const areaList = (t: Translate, areas: AgentArea[]) => areas.map((area) => t(`vaArea_${area}`))
// Few enough areas for one page each, so nothing scrolls.
const areaGroups = {
  market: ['keywords', 'research', 'domains', 'competitors', 'backlinks'],
  measure: ['rankings', 'local', 'ai_visibility', 'audit', 'search_console', 'visitors'],
  work: ['content', 'actions', 'reports', 'knowledge', 'automation', 'sites', 'team'],
} as const satisfies Record<string, readonly AgentArea[]>
type Fine = RightsProps & { withEnd?: boolean }
// Everything beyond reading, writing and budget. A stored connection keeps its end.
function fineSections(props: Fine) {
  const { choice, set, name } = props
  const { t } = props.shell
  const right = (area: AgentArea) => ({
    label: t(`vaArea_${area}`),
    value: choice.areas[area],
    options: areaChoices(area).map((value) => ({ value, label: t(`vaRight_${value}`) })),
    change: (value: AreaRight) => set({ ...choice, areas: { ...choice.areas, [area]: value } }),
  })
  return [
    ...(['market', 'measure', 'work'] as const).map((id) => ({
      id,
      title: t(`vaGroup_${id}`),
      about: t('vaFineAreasText', { program: name }),
      body: (
        <div className="va-areas">
          {areaGroups[id].map((area) => (
            <div key={area}>
              <span>{t(`vaArea_${area}`)}</span>
              <Segments {...right(area)} />
            </div>
          ))}
        </div>
      ),
    })),
    {
      id: 'trash',
      title: t('vaFineTrash'),
      about: t('vaFineTrashText'),
      body: (
        <Check
          label={t('vaFineTrashCheck')}
          disabled={!Object.values(choice.areas).includes('write')}
          checked={choice.trash}
          change={(trash) => set({ ...choice, trash })}
        />
      ),
    },
    ...(props.canBuy
      ? [
          {
            id: 'money',
            title: t('vaFineMoney'),
            about: t(choice.budget ? 'vaFineMoneyText' : 'vaFineMoneyNone'),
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
            body: <EndChoice {...props} />,
          },
        ]
      : []),
  ]
}

// Opens a window with everything behind it.
export const OpenRow = ({
  title,
  text,
  marked = false,
  open,
}: {
  title: string
  text: string
  marked?: boolean
  open: () => void
}) => (
  <Button variant="ghost" className="va-open" onClick={open}>
    <strong>{title}</strong>
    <span className={marked ? 'changed' : undefined}>{text}</span>
    <Icon name="next" />
  </Button>
)
// One row of the same height, whatever was changed behind it.
export function FineRow(props: Fine) {
  const { choice, set } = props
  const { t } = props.shell
  const [open, setOpen] = useState(false)
  const changes = changeCount(choice)
  return (
    <div className="va-row">
      <OpenRow
        title={t('vaFine')}
        text={changes ? t('vaChanges', { count: changes }) : t('vaFineAbout')}
        marked={changes > 0}
        open={() => setOpen(true)}
      />
      {changes > 0 && (
        <Button variant="link" onClick={() => set(withLevel(choice, choice.level))}>
          {t('vaReset')}
        </Button>
      )}
      {open && <FineDialog {...props} close={() => setOpen(false)} />}
    </div>
  )
}
// Nothing applies before "Apply". The window keeps its size on every section. It stands
// outside the form that opened it, so Enter in a field never sends that form.
function FineDialog({ close, ...props }: Fine & { close: () => void }) {
  const { t } = props.shell
  const [draft, edit] = useState(props.choice)
  const sections = fineSections({ ...props, choice: draft, set: edit })
  const [chosen, choose] = useState('market')
  return createPortal(
    <Dialog title={t('vaFine')} close={close} closeLabel={t('close')}>
      <div className="va-finer">
        <nav aria-label={t('vaFine')}>
          {sections.map(({ id, title }) => (
            <Button
              key={id}
              variant="ghost"
              active={id === chosen}
              aria-current={id === chosen || undefined}
              onClick={() => choose(id)}
            >
              {title}
            </Button>
          ))}
        </nav>
        <Select
          label={t('vaFine')}
          value={chosen}
          options={sections.map(({ id, title }) => ({ value: id, label: title }))}
          change={choose}
        />
        <div className="va-finer-body">
          {sections.map(({ id, title, about, body }) => (
            <section key={id} inert={id !== chosen}>
              <h3>{title}</h3>
              <p className="sub">{about}</p>
              {body}
            </section>
          ))}
        </div>
      </div>
      <div className="actions end">
        <Button onClick={close}>{t('cancel')}</Button>
        <Button
          variant="primary"
          disabled={!moneyFits(draft.budget)}
          onClick={() => {
            props.set(draft)
            close()
          }}
        >
          {t('vaApply')}
        </Button>
      </div>
    </Dialog>,
    document.body,
  )
}
