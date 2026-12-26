import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { Button, ChoiceTable, Dialog, Field, Icon, Select } from '@crawlfoundry/ui'
import { limitText, parseCents } from './connect-parts.tsx'
import type { Translate } from './messages.ts'
import {
  changeCount,
  levels,
  mayAsk,
  moneyFits,
  rightsOf,
  withBudget,
  withLevel,
  withOwnBudget,
  type Choice,
} from './program-choice.ts'
import { budgetSteps, fineSections, type RightsProps } from './program-rights.tsx'

// Text that changes with a choice keeps the room of its longest version, so nothing around
// it moves. The spare text is painted by CSS and exists for nobody else.
export function Steady({ spare, children }: { spare: string; children: string }) {
  return (
    <span className="va-steady" data-spare={spare}>
      <span>{children}</span>
    </span>
  )
}

// Marks the place of a control in a translated line. Names from outside lose it.
const gap = '\uE000'
const around = (text: string) => {
  const at = text.indexOf(gap)
  return [text.slice(0, at).trim(), text.slice(at + 1).trim()] as const
}
// A word of the sentence that opens the native list.
function Slot<T extends string>({
  missing = false,
  children,
  ...select
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  change: (value: T) => void
  missing?: boolean
  children: ReactNode
}) {
  return (
    <Select
      {...select}
      className={'va-slot' + (missing ? ' missing' : '')}
      face={
        <>
          <span>{children}</span>
          <Icon name="expand" />
        </>
      }
    />
  )
}

export const siteText = (t: Translate, [domain = '', ...more]: readonly string[]) =>
  more.length ? t('vaSiteMore', { domain, count: more.length }) : domain
export type SitePlace = {
  // What the sentence says, empty while no website is chosen.
  text: string
  value: string
  options: { value: string; label: string }[]
  change: (id: string) => void
}
// One sentence with three places to change: website, level and amount. Its lines are
// always there and never wrap, so every choice keeps the height.
export function Sentence({ site, ...rights }: RightsProps & { site: SitePlace }) {
  const { choice, set, name, canBuy } = rights
  const { t, locale } = rights.shell
  const { budget, level } = choice
  const [picked, pick] = useState(false)
  const own = !!budget && (picked || !budgetSteps.some((step) => step === budget.perPeriodCents))
  const program = name.replaceAll(gap, '')
  const [forBefore, forAfter] = around(t('vaSaySite', { program, site: gap }))
  const [doBefore, doAfter] = around(t(budget ? 'vaSayLevel' : 'vaSayLevelNothing', { level: gap }))
  const [payBefore, payAfter] = around(t('vaSayMoney', { amount: gap }))
  const nothing = t(level === 'view' ? 'vaSayNothing' : 'vaSayNothingAlone')
  const amount = (cents: number) =>
    cents ? t('vaSayAmount', { amount: limitText(cents, locale) }) : nothing
  const allowed = levels.filter((value) => value !== 'buy' || canBuy)
  return (
    <div className="va-sentence" role="group" aria-label={t('vaMay', { program: name })}>
      <p data-line="site">
        <span className="va-cut">{forBefore}</span>
        {site.options.length > 1 ? (
          <Slot
            label={t('vaSite')}
            missing={!site.text}
            value={site.value}
            options={
              site.value ? site.options : [{ value: '', label: t('vaSitePlease') }, ...site.options]
            }
            change={site.change}
          >
            {site.text || t('vaSayWhich')}
          </Slot>
        ) : (
          <strong className="va-cut">{site.text}</strong>
        )}
        {forAfter && <span className="va-cut">{forAfter}</span>}
      </p>
      <p data-line="level">
        <span className="va-keep">
          {doBefore && <span>{doBefore}</span>}
          <Slot
            label={t('vaSayLevelLabel')}
            value={level}
            options={allowed.map((value) => ({ value, label: t(`vaSay_${value}`) }))}
            change={(value) => set(withLevel(choice, value))}
          >
            {t(`vaSay_${level}`)}
          </Slot>
        </span>
        {doAfter && <span>{doAfter}</span>}
      </p>
      <p data-line="money">
        {payBefore && <span>{payBefore}</span>}
        {canBuy ? (
          <AmountSlot
            {...rights}
            own={own}
            pick={pick}
            options={[
              ...budgetSteps.map((step) => ({ value: String(step), label: amount(step) })),
              { value: 'own', label: t('vaOtherAmount') },
            ]}
            text={amount(budget?.perPeriodCents ?? 0)}
          />
        ) : (
          <strong>{nothing}</strong>
        )}
        {payAfter && <span>{payAfter}</span>}
      </p>
    </div>
  )
}
// The amount, or a field for an own one in the same line.
function AmountSlot({
  choice,
  set,
  shell: { t },
  own,
  pick,
  options,
  text,
}: RightsProps & {
  own: boolean
  pick: (own: boolean) => void
  options: { value: string; label: string }[]
  text: string
}) {
  const cents = choice.budget?.perPeriodCents ?? 0
  const [typed, type] = useState<string>()
  const field = useRef<HTMLSpanElement>(null)
  const [asked, ask] = useState(false)
  useEffect(() => {
    if (asked) field.current?.querySelector('input')?.select()
  }, [asked])
  const [before, after] = around(t('vaSayOwn', { field: gap }))
  return (
    <>
      {own && (
        <>
          {before && <span>{before}</span>}
          <span
            ref={field}
            className="va-own"
            // Enter confirms the amount, never the whole agreement.
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault()
            }}
          >
            <Field
              type="text"
              inputMode="decimal"
              autoComplete="off"
              maxLength={8}
              label={t('vaOtherAmountLabel')}
              value={typed !== undefined && parseCents(typed) === cents ? typed : String(cents / 100)}
              change={(value) => {
                type(value)
                set(withOwnBudget(choice, parseCents(value)))
              }}
            />
          </span>
        </>
      )}
      <Slot
        label={t('vaBudget')}
        value={own ? 'own' : String(cents)}
        options={options}
        change={(value) => {
          const free = value === 'own'
          pick(free)
          ask(free)
          type(undefined)
          if (!free) set(withBudget(choice, Number(value)))
          else if (!choice.budget) set(withBudget(choice, 3000))
        }}
      >
        {own ? after : text}
      </Slot>
    </>
  )
}

type Mark = 'yes' | 'part' | 'ask' | 'no'
const words = { yes: 'vaMark_yes', part: 'vaMark_part', ask: 'vaMark_ask', no: 'vaMark_no' } as const
// What a set of areas adds up to.
const sum = (areas: readonly boolean[]): Mark =>
  areas.every(Boolean) ? 'yes' : areas.some(Boolean) ? 'part' : 'no'
const questions = [
  'research',
  'keywords',
  'rankings',
  'ai_visibility',
] as const satisfies readonly AgentArea[]
function marksOf(choice: Choice): Record<'read' | 'questions' | 'edit' | 'check' | 'buy', Mark> {
  const { team, ...areas } = choice.areas
  return {
    read: sum([team, ...Object.values(areas)].map((right) => right !== 'off')),
    questions: sum(questions.map((area) => areas[area] !== 'off')),
    edit: sum(Object.values(areas).map((right) => right === 'write')),
    check: areas.audit === 'write' ? 'yes' : 'no',
    buy: choice.budget ? 'yes' : choice.level !== 'view' && mayAsk(rightsOf(choice)) ? 'ask' : 'no',
  }
}
// The three levels side by side. A whole column chooses its level.
export function LevelTable({ choice, set, name, canBuy, shell: { t } }: RightsProps) {
  const marks = levels.map((level) =>
    marksOf(choice.level === level ? choice : withLevel(choice, level)),
  )
  return (
    <ChoiceTable
      label={t('vaMay', { program: name })}
      value={choice.level}
      options={levels.map((level) => ({
        value: level,
        label: t(`vaLevel_${level}`),
        disabled: level === 'buy' && !canBuy,
      }))}
      rows={(['read', 'questions', 'edit', 'check', 'buy'] as const).map((row) => ({
        id: row,
        label: t(`vaRow_${row}`),
        cells: marks.map((column) => <Cell key={row} mark={column[row]} text={t(words[column[row]])} />),
      }))}
      change={(level) => set(withLevel(choice, level))}
    />
  )
}
const Cell = ({ mark, text }: { mark: Mark; text: string }) =>
  mark === 'part' || mark === 'ask' ? (
    <span>{text}</span>
  ) : (
    <>
      {mark === 'yes' && <Icon name="check" />}
      <span className="sr">{text}</span>
    </>
  )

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

type Fine = RightsProps & { withEnd: boolean; withBudget: boolean }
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
  const [chosen, choose] = useState('areas')
  const changes = changeCount(draft)
  return createPortal(
    <Dialog title={t('vaFine')} close={close} closeLabel={t('close')}>
      <div className="va-finer">
        <nav aria-label={t('vaFine')}>
          {sections.map(({ id, title, now }) => (
            <Button
              key={id}
              variant="ghost"
              aria-current={id === chosen || undefined}
              onClick={() => choose(id)}
            >
              <strong>{title}</strong>
              <span>{now}</span>
            </Button>
          ))}
        </nav>
        <div className="va-finer-body">
          {sections.map(({ id, title, about, body }) => (
            <section key={id} data-on={id === chosen || undefined}>
              <h3>{title}</h3>
              <p className="sub">{about}</p>
              {body}
            </section>
          ))}
        </div>
      </div>
      <div className="va-foot">
        {changes > 0 && (
          <Button variant="link" onClick={() => edit(withLevel(draft, draft.level))}>
            {t('vaReset')}
          </Button>
        )}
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
