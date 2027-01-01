import { useEffect, useRef, useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ClientBudgets, Organization } from '@crawlfoundry/contracts/organization'
import {
  Button,
  EmptyState,
  GhostTable,
  Icon,
  Loading,
  Notice,
  Panel,
  Table,
  type SymbolName,
} from '@crawlfoundry/ui'
import {
  amountOf,
  budgetOf,
  freeOf,
  levelOf,
  monthOf,
  spentOf,
  verdictOf,
  type BudgetItem,
} from './budget-data.ts'
import { useBudgetEdit, type BudgetEdit } from './budget-edit.ts'
import { AmountField, BudgetMeter, Hint, useNarrow } from './budget-parts.tsx'
import type { Customer, SiteRow } from './customers-data.ts'
import { SiteButton } from './customers-sites.tsx'
import { ProblemReference } from './evidence.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro } from './order-money-data.ts'

// Who sees the budget of a whole client. Known before anything loads, so the head keeps its form.
export const readsClientBudget = (o: Organization) =>
  o.role !== 'member' ||
  ((o.billing || o.level === 'manage') && (o.scope === 'all' || o.scope === 'customer'))

type Query = UseQueryResult<ClientBudgets>
type Words = Pick<OrganizationPage, 't' | 'locale'>

export function BudgetTile({
  query,
  client,
  active,
  select,
  t,
  locale,
}: Words & { query: Query; client: string; active: boolean; select: () => void }) {
  const item = budgetOf(query.data, 'customer', client)
  const used = item && spentOf(item)
  const free = item && freeOf(item)
  const money = (cents: number | null | undefined) => (cents == null ? '–' : euro(cents, locale))
  return (
    <Button
      className="cu-tab"
      aria-pressed={active}
      onClick={select}
      title={item && used === null ? t('buUnknown') : undefined}
    >
      <span className="cu-tab-title">
        <strong>{t('buTitle')}</strong>
        <span className="sub">
          {!item
            ? query.isPending
              ? '\u00a0'
              : t('buUnread')
            : item.maximumCents === null
              ? t('buNone')
              : t('buOf', { amount: money(item.maximumCents) })}
        </span>
      </span>
      <span className="cu-values">
        <span>
          <span className="sub">{t('buUsed')}</span>
          <strong>{money(used)}</strong>
        </span>
        {!!item?.reservedCents && (
          <span>
            <span className="sub">{t('buHeld')}</span>
            <strong>{money(item.reservedCents)}</strong>
          </span>
        )}
        {item?.maximumCents != null && (
          <span>
            <span className="sub">{t('buFree')}</span>
            <strong className="bu-left" data-level={levelOf(item)}>
              {money(free)}
            </strong>
          </span>
        )}
      </span>
    </Button>
  )
}

type Board = {
  page: OrganizationPage
  budgets: ClientBudgets
  whole: BudgetItem
  edit: BudgetEdit
  month: ReturnType<typeof monthOf>
  admin: boolean
}

export function BudgetBoard({
  page,
  query,
  client,
  rows,
}: {
  page: OrganizationPage
  query: Query
  client: Customer
  rows: SiteRow[]
}) {
  const { t } = page
  const whole = budgetOf(query.data, 'customer', client.id)
  if (query.data && whole)
    return <Loaded page={page} budgets={query.data} whole={whole} client={client} rows={rows} />
  if (query.isPending)
    return (
      <Panel>
        <Loading label={t('loading')} />
      </Panel>
    )
  return (
    <Panel>
      <Notice
        alert
        tone="red"
        title={t('buFailed')}
        description={<ProblemReference error={query.error} />}
        action={
          <Button
            icon="refresh"
            onClick={() => {
              query.refetch().catch(() => undefined)
            }}
          >
            {t('retry')}
          </Button>
        }
      />
    </Panel>
  )
}

function Loaded({
  page,
  budgets,
  whole,
  client,
  rows,
}: {
  page: OrganizationPage
  budgets: ClientBudgets
  whole: BudgetItem
  client: Customer
  rows: SiteRow[]
}) {
  const { locale, view } = page
  const board: Board = {
    ...{ page, budgets, whole },
    edit: useBudgetEdit(view.organization, budgets),
    month: monthOf(budgets.zone, locale),
    admin: view.organization.role !== 'member',
  }
  const own = rows.some((row) => budgetOf(budgets, 'workspace', row.id)?.maximumCents != null)
  if (whole.maximumCents === null && !own && !board.edit.draft)
    return <FirstBudget board={board} name={client.name} />
  return (
    <Panel className="bu-board">
      <WholeClient board={board} />
      <SiteBudgets board={board} rows={rows} />
    </Panel>
  )
}

const suggestions = [2500, 5000, 10000]
function FirstBudget({ board: { page, whole, edit, month }, name }: { board: Board; name: string }) {
  const { t, locale } = page
  const [text, write] = useState('')
  const cents = amountOf(text)
  const set = (amount: number) => edit.submit(whole, amount)
  return (
    <EmptyState
      state="empty"
      backdrop={
        <GhostTable
          label={t('buTitle')}
          columns={[t('site'), t('buTitle'), t('buUsed'), t('buFree')]}
          rows={6}
        />
      }
      title={t('buAsk', { name })}
      note={
        whole.usedCents === null
          ? t('buAskUnknown')
          : t('buAskNote', { month: month.name, used: euro(whole.usedCents, locale) })
      }
      action={
        whole.canChange ? (
          <form
            className="bu-first"
            onSubmit={(event) => {
              event.preventDefault()
              if (cents) set(cents)
            }}
          >
            {suggestions
              .filter((amount) => whole.ceilingCents === null || amount <= whole.ceilingCents)
              .map((amount) => (
                <Button key={amount} disabled={edit.busy} onClick={() => set(amount)}>
                  {euro(amount, locale).replace(/[.,]00/, '')}
                </Button>
              ))}
            <AmountField
              label={t('buOther')}
              placeholder={t('buAmount')}
              text={text}
              change={write}
              bad={cents === undefined}
              disabled={edit.busy}
            />
            <Button type="submit" variant="primary" disabled={edit.busy || !cents}>
              {t('buSet')}
            </Button>
          </form>
        ) : undefined
      }
      fine={
        edit.problem ? (
          <span role="alert">{t(...edit.problem)}</span>
        ) : (
          !whole.canChange && t('buAskRead')
        )
      }
    />
  )
}

// What the open line would do, or why it was not saved.
function judge({ whole, edit, month, admin, page }: Board, item: BudgetItem) {
  const { draft } = edit
  if (!draft) return undefined
  const verdict = verdictOf(item, draft.text, {
    client: item.kind === 'workspace' ? whole.maximumCents : undefined,
    ceiling: admin ? amountOf(draft.top) : item.ceilingCents,
    ...{ admin, month },
    locale: page.locale,
  })
  return {
    ...verdict,
    ceiling: admin ? (amountOf(draft.top) ?? null) : item.ceilingCents,
    bad: verdict.bad,
    failed: edit.problem !== undefined,
    text: page.t(...(edit.problem ?? verdict.say)),
  }
}
type Judged = NonNullable<ReturnType<typeof judge>>
const Verdict = ({ judged }: { judged: Judged }) => (
  <small
    className="bu-note"
    role={judged.failed ? 'alert' : 'status'}
    data-bad={judged.bad || judged.failed || undefined}
  >
    {judged.text}
  </small>
)
function Ceiling({ board: { page, edit } }: { board: Board }) {
  const { t } = page
  return (
    <span className="bu-ceiling">
      <span className="bu-note">
        <Hint tip={t('buCeilingTip')}>{t('buCeiling')}</Hint>
      </span>
      <AmountField
        label={t('buCeiling')}
        text={edit.draft?.top ?? ''}
        change={edit.limit}
        placeholder={t('buNoCeiling')}
        disabled={edit.busy}
      />
    </span>
  )
}
function Amount({
  board: { page, edit },
  judged,
  label,
}: {
  board: Board
  judged: Judged
  label: string
}) {
  return (
    <AmountField
      label={label}
      text={edit.draft?.text ?? ''}
      change={edit.write}
      placeholder={page.t('buWithout')}
      bad={judged.bad}
      disabled={edit.busy}
    />
  )
}
const unchanged = (item: BudgetItem, judged: Judged) =>
  judged.cents === item.maximumCents && judged.ceiling === item.ceilingCents
function Save({
  board: { page, edit },
  item,
  judged,
}: {
  board: Board
  item: BudgetItem
  judged: Judged
}) {
  return (
    <Button
      type="submit"
      variant="primary"
      disabled={edit.busy || judged.bad || unchanged(item, judged)}
      onClick={() => {
        if (judged.cents !== undefined)
          edit.submit(edit.draft?.seen ?? item, judged.cents, judged.ceiling)
      }}
    >
      {page.t(edit.busy ? 'ssSaving' : 'save')}
    </Button>
  )
}
function IconButton({
  icon,
  label,
  act,
  disabled = false,
}: {
  icon: SymbolName
  label: string
  act: () => void
  disabled?: boolean
}) {
  return (
    <Button
      variant="ghost"
      className="icon-only"
      icon={icon}
      disabled={disabled}
      data-pencil={icon === 'edit' || undefined}
      aria-label={label}
      title={label}
      onClick={act}
    />
  )
}
// The first field takes the focus, and afterwards the pencil that opened it. On a narrow page
// the fields stand in the next line. Escape leaves, Enter saves.
function useOpen<T extends HTMLElement>(open: boolean) {
  const host = useRef<T>(null)
  const was = useRef(false)
  useEffect(() => {
    const line = host.current
    if (open)
      (line?.querySelector('input') ?? line?.nextElementSibling?.querySelector('input'))?.select()
    else if (was.current)
      line?.querySelector<HTMLElement>('[data-pencil]')?.focus({ preventScroll: true })
    was.current = open
  }, [open])
  return host
}
const keys = (edit: BudgetEdit) => (event: React.KeyboardEvent<HTMLElement>) => {
  if (event.key === 'Escape') edit.stop()
  if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
  event.preventDefault()
  const save = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[type=submit]')]
  save.find((button) => button.offsetParent)?.click()
}

function WholeClient({ board }: { board: Board }) {
  const { page, whole, edit, month, admin } = board
  const { t, locale } = page
  const open = edit.draft?.seen.target === whole.target
  const judged = open ? judge(board, whole) : undefined
  const host = useOpen<HTMLDivElement>(open)
  const level = levelOf(whole)
  const names = whole.managers?.names.join(', ')
  const others = whole.managers ? whole.managers.count - whole.managers.names.length : 0
  return (
    <div className="bu-whole" ref={host} onKeyDown={judged && keys(edit)}>
      <div>
        <h2>{t('buWhole')}</h2>
        {judged ? (
          <div className="bu-edit">
            <Amount board={board} judged={judged} label={t('buMonthly')} />
            <Save board={board} item={whole} judged={judged} />
            <IconButton icon="close" label={t('cancel')} act={edit.stop} disabled={edit.busy} />
          </div>
        ) : (
          <span className="bu-now">
            {whole.maximumCents === null ? (
              <span className="sub">{t('buNone')}</span>
            ) : (
              <>
                <b>{euro(whole.maximumCents, locale)}</b>
                <span className="sub">
                  {t(whole.setBy === 'admin' && !admin ? 'buByAdmin' : 'buPerMonth')}
                </span>
              </>
            )}
            {whole.canChange ? (
              <IconButton icon="edit" label={t('buEdit')} act={() => edit.begin(whole)} />
            ) : (
              <span className="bu-note">
                <Hint
                  tip={
                    names
                      ? t(others > 0 ? 'buWhoMore' : 'buWho', { names, count: others })
                      : t('buReadTip')
                  }
                >
                  {t('buReadOnly')}
                </Hint>
              </span>
            )}
          </span>
        )}
        {!judged && whole.maximumCents !== null && (
          <p className="bu-stop">
            {level === 'full' ? (
              <>
                <Icon name="pause" />
                <b>{t('buPaused', { date: month.next })}</b> {t('buFreeRuns')}
              </>
            ) : (
              <Hint tip={t('buAfterTip', { date: month.next })}>
                {t('buAfter', { date: month.next })}
              </Hint>
            )}
          </p>
        )}
      </div>
      {judged && (
        <div className="bu-under">
          <Verdict judged={judged} />
          {admin && <Ceiling board={board} />}
        </div>
      )}
      <BudgetMeter item={whole} level={level} t={t} locale={locale} />
    </div>
  )
}

type Row = { row: SiteRow; item: BudgetItem | undefined }
const columns = {
  site: { label: 'site', value: ({ row }: Row) => row.domain },
  max: { label: 'buTitle', value: ({ item }: Row) => item?.maximumCents },
  used: { label: 'buUsed', value: ({ item }: Row) => item && spentOf(item) },
  held: { label: 'buHeld', value: ({ item }: Row) => item?.reservedCents },
  free: { label: 'buFree', value: ({ item }: Row) => item && freeOf(item) },
} as const satisfies Record<
  string,
  { label: Label; value: (row: Row) => string | number | null | undefined }
>
type Column = keyof typeof columns

function sorted(rows: Row[], sort: { by: Column; down: boolean } | undefined, locale: string) {
  if (!sort) return rows
  const { value } = columns[sort.by]
  return rows.toSorted((a, b) => {
    const [x, y] = [value(a), value(b)]
    // What is unknown stays at the end.
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    const order = typeof x === 'string' ? x.localeCompare(String(y), locale) : x - Number(y)
    return sort.down ? -order : order
  })
}

function SiteBudgets({ board, rows }: { board: Board; rows: SiteRow[] }) {
  const { page, budgets } = board
  const { t, locale } = page
  const [sort, setSort] = useState<{ by: Column; down: boolean }>()
  const { host, narrow } = useNarrow(918)
  const items = sorted(
    rows.map((row) => ({ row, item: budgetOf(budgets, 'workspace', row.id) })),
    sort,
    locale,
  )
  return (
    <div className="bu-sites" ref={host} data-narrow={narrow || undefined}>
      <Table caption={t('buTitle')}>
        <thead>
          <tr>
            {Object.entries(columns).map(([key, { label }]) => {
              const by = key as Column
              const active = sort?.by === by
              return (
                <th
                  key={key}
                  scope="col"
                  aria-sort={active ? (sort.down ? 'descending' : 'ascending') : undefined}
                >
                  <Button
                    variant="ghost"
                    onClick={() => setSort({ by, down: active ? !sort.down : by !== 'site' })}
                  >
                    {t(label)}
                    <Icon name={active ? (sort.down ? 'down' : 'up') : 'sort'} />
                  </Button>
                </th>
              )
            })}
            <th scope="col" className="bu-bar">
              <span className="sr">{t('buUsed')}</span>
            </th>
            <th scope="col" className="bu-do">
              <span className="sr">{t('buChange')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map(({ row, item }) => (
            <SiteBudget key={row.id} {...{ board, row, item, narrow }} />
          ))}
        </tbody>
      </Table>
    </div>
  )
}

// A figure that is not known says why. It is never shown as zero.
const None = ({ tip }: { tip: string }) => (
  <span className="sub">
    <Hint tip={tip}>–</Hint>
  </span>
)
// The same on a narrow page, below the name.
function Summary({ item, t, locale }: Words & { item: BudgetItem }) {
  const spent = spentOf(item)
  if (spent === null) return null
  const used = euro(spent, locale)
  return (
    <span className="bu-note">
      {item.maximumCents === null
        ? t('buUsedOwn', { used })
        : t('buUsedOf', { used, maximum: euro(item.maximumCents, locale) })}
      {!!item.reservedCents && ', ' + t('buHeldLine', { held: euro(item.reservedCents, locale) })}
    </span>
  )
}
function Taken({ item, t, locale }: Words & Pick<Row, 'item'>) {
  const used = item && spentOf(item)
  const held = item?.reservedCents
  const none = <None tip={t(item ? 'buUnknown' : 'buSiteHidden')} />
  return (
    <>
      <td>{used == null ? none : euro(used, locale)}</td>
      <td>
        {held == null ? (
          none
        ) : held ? (
          <Hint tip={t('buHeldTip')}>{euro(held, locale)}</Hint>
        ) : (
          <span className="sub">{euro(0, locale)}</span>
        )}
      </td>
    </>
  )
}

function SiteBudget({ board, row, item, narrow }: { board: Board; narrow: boolean } & Row) {
  const { page, edit, admin } = board
  const { t, locale } = page
  const open = !!item && edit.draft?.seen.target === item.target
  const judged = open ? judge(board, item) : undefined
  // The fields stand in the columns or, on a narrow page, in a line of their own.
  const inside = narrow ? undefined : judged
  const host = useOpen<HTMLTableRowElement>(open)
  const name = row.site?.displayName || row.domain
  const money = (cents: number) => euro(cents, locale)
  const level = item && levelOf(item)
  const free = item && freeOf(item)
  const none = (tip: Label) => <None tip={t(tip)} />
  const label = t('buFor', { name })
  return (
    <>
      <tr className={judged && 'open'} ref={host} onKeyDown={judged && keys(edit)}>
        <th scope="row">
          {row.site ? <SiteButton page={page} site={row.site} /> : <bdi>{row.domain}</bdi>}
          {inside ? (
            <Verdict judged={inside} />
          ) : (
            narrow && item && <Summary item={item} t={t} locale={locale} />
          )}
        </th>
        <td>
          {inside ? (
            <Amount board={board} judged={inside} label={label} />
          ) : !item ? (
            none('buSiteHidden')
          ) : item.maximumCents === null ? (
            <span className="sub">
              <Hint tip={t('buAsClientTip')}>{t('buAsClient')}</Hint>
            </span>
          ) : item.setBy === 'admin' && !admin ? (
            <Hint tip={t('buAdminTip')}>{money(item.maximumCents)}</Hint>
          ) : (
            money(item.maximumCents)
          )}
        </td>
        {inside && admin ? (
          <td colSpan={2}>
            <Ceiling board={board} />
          </td>
        ) : (
          <Taken item={item} t={t} locale={locale} />
        )}
        <td>
          {free == null ? (
            none(!item ? 'buSiteHidden' : item.maximumCents === null ? 'buFreeAsClient' : 'buUnknown')
          ) : (
            <b className="bu-left" data-level={level}>
              {money(free)}
            </b>
          )}
        </td>
        <td className="bu-bar">
          {inside && item ? (
            <Save board={board} item={item} judged={inside} />
          ) : (
            item && <BudgetMeter item={item} level={level} t={t} locale={locale} />
          )}
        </td>
        <td className="bu-do">
          {judged ? (
            <IconButton icon="close" label={t('cancel')} act={edit.stop} disabled={edit.busy} />
          ) : (
            item?.canChange && (
              <IconButton
                icon="edit"
                label={t('buEditFor', { name })}
                act={() => edit.begin(item)}
                disabled={edit.busy}
              />
            )
          )}
        </td>
      </tr>
      {narrow && judged && item && (
        <tr className="bu-row" onKeyDown={keys(edit)}>
          <td colSpan={3}>
            <div className="bu-edit">
              <Amount board={board} judged={judged} label={label} />
              {admin && <Ceiling board={board} />}
              <Save board={board} item={item} judged={judged} />
            </div>
            <Verdict judged={judged} />
          </td>
        </tr>
      )}
    </>
  )
}
