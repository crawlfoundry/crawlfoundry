import './admin-board.css'
import { useState, type ReactNode } from 'react'
import type { OperatorFigures } from '@crawlfoundry/contracts/operator-board'
import {
  BillTable,
  Button,
  DataTable,
  EmptyState,
  Icon,
  Loading,
  Meter,
  Segments,
  type BillRow,
  type Column as TableColumn,
} from '@crawlfoundry/ui'
import { Broken, Hint, sells } from './admin-board-parts.tsx'
import { DailyMail } from './admin-daily.tsx'
import { DayPlot } from './admin-figures-chart.tsx'
import {
  change,
  columns,
  columnSum,
  daily,
  isEmpty,
  monthOf,
  productRows,
  shifted,
  type Column,
  type Product,
  type Sum,
} from './admin-figures-data.ts'
import type { Admin } from './admin-state.ts'
import { useSessionPage } from './context.ts'
import { Spark } from './dashboard-metrics.tsx'
import { share } from './funds-data.ts'
import type { Label } from './messages.ts'
import { useBoard, useFigures } from './operator-board-api.ts'
import { euro } from './order-money.tsx'
import { SettingsSection } from './site-settings-form.tsx'

type Data = NonNullable<ReturnType<typeof useFigures>['data']>
const names = {
  cloud: 'obCloud',
  connect: 'obConnect',
  selfhost: 'obOwn',
  all: 'obAll',
} as const satisfies Record<Column, Label>

const monthText = (month: string, locale: string, form: 'month' | 'year' = 'year') =>
  new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'long',
    ...(form === 'year' ? { year: 'numeric' } : {}),
  }).format(Date.parse(month + '-01'))

export function AdminFigures({ admin }: { admin: Admin }) {
  const { t, search, go, locale } = useSessionPage()
  const current = monthOf(Date.now())
  const month = search.adMonth && search.adMonth < current ? search.adMonth : current
  const show = (next: string) =>
    go('/betreiber', { s: 'figures', ...(next === current ? {} : { adMonth: next }) }, true)
  const query = useFigures(month)
  const board = useBoard()
  const tools = (
    <span className="ob-tools">
      <span className="ob-month" role="group" aria-label={t('obMonth')}>
        <Button
          variant="ghost"
          icon="left"
          className="icon-only"
          aria-label={t('obMonthBefore')}
          title={t('obMonthBefore')}
          onClick={() => show(shifted(month, -1))}
        />
        <strong aria-live="polite">{monthText(month, locale)}</strong>
        <Button
          variant="ghost"
          icon="right"
          className="icon-only"
          aria-label={t('obMonthAfter')}
          title={t('obMonthAfter')}
          disabled={month === current}
          onClick={() => show(shifted(month, 1))}
        />
      </span>
      <DailyMail admin={admin} board={board} />
    </span>
  )
  if (query.isPending || board.isPending) return <Loading label={t('loading')} />
  if (!query.data)
    return (
      <SettingsSection title={t('obBill')} tools={tools}>
        <Broken title="obFiguresFailed" text="obFiguresFailedText" query={query} />
      </SettingsSection>
    )
  const { data } = query
  const { figures } = data
  const selling =
    sells({ cloud: !!admin.providers?.cloudMarket, board: board.data }) ||
    figures.total.revenueCents + figures.total.giftCents > 0
  const parts = { data, tools, month }
  if (isEmpty(figures))
    return (
      <SettingsSection title={t(selling ? 'obBill' : 'obSpending')} tools={tools}>
        <EmptyState
          state="empty"
          backdrop={selling ? <Bill {...parts} column="all" /> : <Spending {...parts} admin={admin} />}
          title={t(selling ? 'obNoSales' : 'obNoSpending', { month: monthText(month, locale, 'month') })}
          note={t(selling ? 'obNoSalesText' : 'obNoSpendingText')}
          action={
            <Button variant="primary" onClick={() => show(shifted(month, -1))}>
              {t('obSeeBefore')}
            </Button>
          }
        />
      </SettingsSection>
    )
  if (!selling)
    return (
      <SettingsSection title={t('obSpending')} subtitle={t('obSpendingText')} tools={tools}>
        <Spending {...parts} admin={admin} />
      </SettingsSection>
    )
  return <Selling {...parts} />
}

type Parts = { data: Data; tools: ReactNode; month: string }
function Selling({ data, tools, month }: Parts) {
  const { t, locale } = useSessionPage()
  // On a narrow screen one channel at a time, the days follow it.
  const [column, setColumn] = useState<Column>('all')
  const [channel, setChannel] = useState<'all' | 'cloud' | 'connect'>('all')
  const days = daily(data.figures, channel)
  const total = columnSum(data.figures, channel)
  const legend = [
    ['sales', 'obSales', total.revenueCents],
    ['cost', 'obPurchases', total.supplierCents],
    ['margin', 'obBetween', total.marginCents],
  ] as const
  return (
    <>
      <SettingsSection title={t('obBill')} tools={tools}>
        <div className="ob-column">
          <Segments
            label={t('obChannel')}
            value={column}
            options={columns.map((value) => ({
              value,
              label: t(value === 'selfhost' ? 'obOwnShort' : names[value]),
            }))}
            change={(next) => {
              setColumn(next)
              if (next !== 'selfhost') setChannel(next)
            }}
          />
        </div>
        <Bill data={data} month={month} column={column} />
      </SettingsSection>
      <SettingsSection
        title={t('obDays')}
        tools={
          <Segments
            label={t('obChannel')}
            value={channel}
            options={(['all', 'cloud', 'connect'] as const).map((value) => ({
              value,
              label: t(names[value]),
            }))}
            change={setChannel}
          />
        }
      >
        <div className="ob-days">
          <ul className="ob-legend">
            {legend.map(([tone, label, cents]) => (
              <li key={tone}>
                <i className={tone} />
                {t(label)} <b>{euro(cents, locale)}</b>
              </li>
            ))}
          </ul>
          <DayPlot days={days} label={t('obDays')} />
        </div>
      </SettingsSection>
      <Products figures={data.figures} />
    </>
  )
}

// The change against an equally long time before, named in its tip.
function Delta({
  value,
  before,
  part,
  less = false,
}: {
  value: number | null
  before: { from: number; until: number }
  // The month is still running.
  part: boolean
  // Spending less is the good direction.
  less?: boolean
}) {
  const { t, locale } = useSessionPage()
  if (value === null) return null
  const number = Math.round(value)
  const trend = number > 0 ? 'up' : number < 0 ? 'down' : 'equal'
  const good = trend === 'equal' ? 'equal' : (trend === 'up') !== less ? 'up' : 'down'
  const range = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
  }).formatRange(before.from, before.until - 1)
  return (
    <span className={'db-delta ' + good} title={t(part ? 'obComparedPart' : 'obCompared', { range })}>
      {trend !== 'equal' && <Icon name={trend} />}
      {number.toLocaleString(locale, { signDisplay: 'exceptZero' })} %
    </span>
  )
}

const unsold = (column: Column) => column === 'selfhost'
function Bill({ data, column, month }: { data: Data; column: Column; month: string }) {
  const { t, locale } = useSessionPage()
  const { figures, former, before } = data
  const each = <T,>(value: (column: Column) => T) =>
    Object.fromEntries(columns.map((item) => [item, value(item)])) as Record<Column, T>
  const sums = each((item) => columnSum(figures, item))
  const money = (cents: number) => euro(cents, locale)
  const minus = (cents: number) => (cents ? money(-cents) : money(0))
  const nothing = (
    <span className="sub" title={t('obOwnNothing')}>
      –
    </span>
  )
  const row = (
    label: Label,
    help: Label,
    value: (sum: Sum, column: Column) => ReactNode,
    { tone, own = false }: { tone?: 'sum' | 'total'; own?: boolean } = {},
  ): BillRow<Column> => ({
    id: label,
    name: <Hint text={t(label)} help={t(help)} />,
    tone,
    cells: each((item) => (unsold(item) && !own ? nothing : value(sums[item], item))),
  })
  const { all } = sums
  const rows: BillRow<Column>[] = [
    {
      id: 'course',
      name: t('obCourse'),
      cells: each((item) =>
        unsold(item) ? (
          nothing
        ) : (
          <Spark values={daily(figures, item).map((day) => day.revenueCents)} area />
        ),
      ),
    },
    row('obUsed', 'obUsedText', (sum) => money(sum.revenueCents + sum.giftCents)),
    row('obGifts', 'obGiftsText', (sum) => minus(sum.giftCents)),
    row(
      'obSales',
      'obSalesText',
      (sum, item) => (
        <>
          <b>{money(sum.revenueCents)}</b>
          <Delta
            value={change(figures, former, item, 'revenueCents')}
            before={before}
            part={month === monthOf(Date.now())}
          />
        </>
      ),
      { tone: 'sum' },
    ),
    row('obPurchases', 'obPurchasesText', (sum) => minus(sum.supplierCents), { own: true }),
    // Both are rare. Without them the bill ends one line earlier.
    ...(all.paymentFeeCents > 0
      ? [row('obFees', 'obFeesText', (sum) => minus(sum.paymentFeeCents))]
      : []),
    ...(all.uncoveredCents === 0
      ? []
      : [row('obUncovered', 'obUncoveredText', (sum) => minus(sum.uncoveredCents))]),
    row(
      'obMargin',
      'obMarginText',
      (sum, item) => (
        <>
          <b className={sum.marginCents < 0 ? 'minus' : undefined}>{money(sum.marginCents)}</b>
          {!unsold(item) && sum.revenueCents > 0 && sum.marginCents > 0 && (
            <span className="sub">{share(sum.marginCents, sum.revenueCents, locale)}</span>
          )}
        </>
      ),
      { tone: 'total', own: true },
    ),
  ]
  return (
    <BillTable
      caption={t('obBillOf', { month: monthText(month, locale) })}
      columns={columns.map((id) => ({
        id,
        name: unsold(id) ? <Hint text={t(names[id])} help={t('obOwnText')} /> : t(names[id]),
      }))}
      shown={column}
      rows={rows}
      more={[
        row('obLost', 'obLostText', (sum) => money(sum.lostCents), { own: true }),
        row('obOpen', 'obOpenText', (sum) => money(sum.openMaximumCents), { own: true }),
        {
          id: 'credit',
          name: <Hint text={t('obCredit')} help={t('obCreditText')} />,
          wide: (
            <>
              <b>{money(figures.balanceCents)}</b>{' '}
              <span className="sub">
                {t('obGiftedPart', { amount: money(figures.balanceGiftCents) })}
              </span>
            </>
          ),
        },
      ]}
    />
  )
}

function Products({ figures }: { figures: OperatorFigures }) {
  const { t, locale } = useSessionPage()
  const rows = productRows(figures, 'all', t)
  const money = (cents: number) => euro(cents, locale)
  const part = (row: Product) => (row.revenueCents > 0 ? row.marginCents / row.revenueCents : -1)
  const table: TableColumn<Product>[] = [
    {
      id: 'product',
      title: t('obProduct'),
      mobile: true,
      sort: (row) => row.name,
      display: (row) => <strong>{row.name}</strong>,
    },
    {
      id: 'sales',
      title: t('obSales'),
      numeric: true,
      mobile: true,
      sort: (row) => row.revenueCents,
      display: (row) => money(row.revenueCents),
    },
    {
      id: 'cost',
      title: t('obPurchases'),
      numeric: true,
      sort: (row) => row.supplierCents,
      display: (row) => money(row.supplierCents),
    },
    {
      id: 'margin',
      title: t('obMargin'),
      numeric: true,
      mobile: true,
      sort: (row) => row.marginCents,
      display: (row) => money(row.marginCents),
    },
    {
      id: 'part',
      title: t('obPart'),
      numeric: true,
      sort: part,
      display: (row) =>
        row.revenueCents > 0 ? (
          <span className="ob-part" title={t('obPartText')}>
            {row.marginCents < 0 ? '< 0 %' : share(row.marginCents, row.revenueCents, locale)}
            <Meter value={part(row) * 100} />
          </span>
        ) : (
          <span className="sub" title={t('obPartNone')}>
            –
          </span>
        ),
    },
  ]
  return (
    <SettingsSection title={t('obByProduct')}>
      <div className="ob-products">
        <DataTable
          caption={t('obByProduct')}
          rows={rows}
          columns={table}
          identify={(row) => row.id}
          empty={null}
        />
      </div>
    </SettingsSection>
  )
}

// Nobody buys here, so only the bills of the providers count.
function Spending({ data, month, admin }: Omit<Parts, 'tools'> & { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const { figures, former, before } = data
  const { supplierCents } = columnSum(figures, 'all')
  const rows = productRows(figures, 'all', t).filter((row) => row.supplierCents > 0)
  const most = Math.max(1, ...rows.map((row) => row.supplierCents))
  // One limit for the page only adds up while every provider in use has its own.
  const used = (admin.providers?.items ?? []).filter((item) => item.usage.monthCents > 0)
  const limits = used.map(({ settings }) => settings.monthlyLimitCents)
  const limit = limits.every((value) => typeof value === 'number' && value > 0)
    ? limits.reduce<number>((all, value) => all + Number(value), 0)
    : 0
  const current = month === monthOf(Date.now())
  return (
    <>
      <div className="ob-spent">
        <div>
          <strong>{euro(supplierCents, locale)}</strong>
          <Delta
            value={change(figures, former, 'all', 'supplierCents')}
            before={before}
            part={current}
            less
          />
          {current && limit > 0 && (
            <>
              <span className="sub">{t('obOfLimit', { limit: euro(limit, locale) })}</span>
              <Meter value={(supplierCents / limit) * 100} />
            </>
          )}
        </div>
        <DayPlot days={daily(figures, 'all')} label={t('obDays')} bars />
      </div>
      <ul className="ob-shares">
        {rows.map((row) => (
          <li key={row.id}>
            <span>{row.name}</span>
            <Meter value={(row.supplierCents / most) * 100} />
            <b>{euro(row.supplierCents, locale)}</b>
          </li>
        ))}
      </ul>
    </>
  )
}
