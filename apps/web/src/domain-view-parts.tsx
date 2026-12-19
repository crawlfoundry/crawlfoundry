import { useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  Icon,
  SelectionBar,
  type Column,
  type SelectionAction,
} from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { AddKeywords } from './keyword-dialogs.tsx'
import { regionParams } from './keyword-region.ts'
import { euro } from './order-money.tsx'
import type { Block, Tone } from './domain-view-data.ts'
import type { Shared } from './domain-view-model.ts'
import { Swatch, Ghost } from './domain-view-charts.tsx'

// Building parts of the domain overview: cards, numbers with their rating and
// change, the fetch card of a missing block and keyword tables with actions.

export type Span = 3 | 4 | 5 | 6 | 7 | 8 | 12
export function Row({ children }: { children: ReactNode }) {
  return <div className="dv-row">{children}</div>
}
export function Card({
  title,
  info,
  tools,
  switcher,
  span,
  children,
  className = '',
}: {
  title: string
  info?: string | undefined
  tools?: ReactNode
  // A view switch on its own line below the title.
  switcher?: ReactNode
  span: Span
  children: ReactNode
  className?: string
}) {
  return (
    <section className={'panel dv-card c' + span + ' ' + className}>
      <header className="dv-card-head">
        <h2>{title}</h2>
        {info && <Info text={info} />}
        {tools && <div className="dv-card-tools">{tools}</div>}
      </header>
      <div className="dv-card-body">
        {switcher && <div className="dv-switch">{switcher}</div>}
        {children}
      </div>
    </section>
  )
}
export function Info({ text }: { text: string }) {
  return (
    <span className="dv-info" title={text} aria-label={text} role="img">
      <Icon name="info" />
    </span>
  )
}

// A value in the colour of its rating. The rating itself is the title.
export function Num({
  text,
  tone = 'neutral',
  title,
  big = false,
}: {
  text: string
  tone?: Tone
  title?: string | undefined
  big?: boolean
}) {
  return (
    <b className={'dv-num ' + tone + (big ? ' big' : '')} title={title}>
      {text}
    </b>
  )
}
// Change beside a value: arrow and signed number, green when it rises.
export function Delta({
  value,
  text,
  invert = false,
}: {
  value: number | null | undefined
  text: string
  invert?: boolean
}) {
  if (value == null) return null
  const good = invert ? value < 0 : value > 0
  const tone = value === 0 ? 'flat' : good ? 'up' : 'down'
  return (
    <span className={'dv-delta ' + tone}>
      {value !== 0 && <span aria-hidden="true">{value > 0 ? '▲' : '▼'}</span>}
      {text}
    </span>
  )
}
export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <span className="dv-legend">
      {items.map((item) => (
        <span key={item.label}>
          <Swatch color={item.color} dashed={item.dashed} />
          {item.label}
        </span>
      ))}
    </span>
  )
}

// The card of a block without data: as tall as its neighbours, with the price.
export function Missing({
  shared,
  block,
  title,
  span,
}: {
  shared: Shared
  block: Block
  title: string
  span: Span
}) {
  const { t, locale } = usePage()
  const price = shared.priceOf(shared.states[block].due)
  return (
    <Card title={title} span={span} className="dv-missing">
      <Ghost heights={[38, 62, 48, 80, 56, 70, 44]} />
      <div className="dv-missing-foot">
        <span className="sub">{t(blockLabel[block])}</span>
        {shared.canBuy && price !== undefined ? (
          <Button
            variant="ghost"
            icon={shared.busy ? 'loading' : 'download'}
            disabled={shared.busy}
            onClick={() => shared.buy(shared.states[block].due)}
          >
            {t('dvFetch')} · {euro(price, locale)}
          </Button>
        ) : (
          <span className="sub">{t('dvNoData')}</span>
        )}
      </div>
    </Card>
  )
}
export const blockLabel = {
  daily: 'dvBlockDaily',
  figures: 'dvBlockFigures',
  rankings: 'dvBlockRankings',
  rivals: 'dvBlockRivals',
  pages: 'dvBlockPages',
  links: 'dvBlockLinks',
} as const satisfies Record<Block, Label>

// A small fetch button at a card whose block is no longer current.
export function Renew({ shared, block }: { shared: Shared; block: Block }) {
  const { t, locale } = usePage()
  const state = shared.states[block]
  const price = shared.priceOf(state.due)
  if (state.state !== 'stale' || !shared.canBuy || price === undefined) return null
  return (
    <Button
      variant="ghost"
      className="dv-renew"
      icon={shared.busy ? 'loading' : 'refresh'}
      disabled={shared.busy}
      title={t('dvRenewHint')}
      onClick={() => shared.buy(state.due)}
    >
      {euro(price, locale)}
    </Button>
  )
}

// ---------------------------------------------------------------------------
// Selection of table rows with the floating action bar.
export function useChosen() {
  const [chosen, setChosen] = useState<string[]>([])
  return {
    chosen,
    has: (key: string) => chosen.includes(key),
    toggle: (key: string, on: boolean) =>
      setChosen((list) => (on ? [...new Set([...list, key])] : list.filter((k) => k !== key))),
    all: (keys: string[], on: boolean) =>
      setChosen((list) =>
        on ? [...new Set([...list, ...keys])] : list.filter((k) => !keys.includes(k)),
      ),
    clear: () => setChosen([]),
  }
}
export type Chosen = ReturnType<typeof useChosen>

export function usePickColumn<T>(
  chosen: Chosen,
  keys: string[],
  key: (row: T) => string,
  label: (row: T) => string,
): Column<T> {
  const { t } = usePage()
  const all = keys.length > 0 && keys.every((k) => chosen.has(k))
  return {
    id: 'pick',
    title: t('dvChoose'),
    mobile: true,
    header: (
      <Check hiddenLabel label={t('dvChooseAll')} checked={all} change={(on) => chosen.all(keys, on)} />
    ),
    display: (row) => (
      <Check
        hiddenLabel
        label={label(row)}
        checked={chosen.has(key(row))}
        change={(on) => chosen.toggle(key(row), on)}
      />
    ),
  }
}

export function Bar({ chosen, actions }: { chosen: Chosen; actions: SelectionAction[] }) {
  const { t } = usePage()
  if (!chosen.chosen.length) return null
  return (
    <SelectionBar
      label={t('dvSelection')}
      count={t('dvChosen', { count: chosen.chosen.length })}
      actions={actions}
      close={chosen.clear}
      closeLabel={t('close')}
      moreLabel={t('dvMore')}
    />
  )
}

// Keyword actions: into the rankings list, into the keyword database, compare.
export function useKeywordActions(chosen: Chosen, market: Market) {
  const { t, site, openSite, search } = usePage()
  const [dialog, setDialog] = useState<'track' | 'save'>()
  const allowed = !!site.modules?.includes('keywords') && site.canStart
  const actions: SelectionAction[] = [
    {
      id: 'track',
      label: t('dvToRankings'),
      short: t('dvToRankingsShort'),
      icon: 'trend',
      priority: 1,
      disabled: !allowed,
      run: () => setDialog('track'),
    },
    {
      id: 'save',
      label: t('dvToLibrary'),
      short: t('dvToLibraryShort'),
      icon: 'bookmark',
      priority: 2,
      disabled: !allowed,
      run: () => setDialog('save'),
    },
    {
      id: 'compare',
      label: t('dvCompareKeywords'),
      short: t('dvCompare'),
      icon: 'compare',
      priority: 3,
      run: () =>
        openSite(site, '/domains', {
          cpView: 'keywords',
          kwText: chosen.chosen[0],
          ...regionParams(market),
          zeit: search.zeit,
        }),
    },
  ]
  const modal = dialog && (
    <AddKeywords
      initial={[...chosen.chosen]}
      origin="domains"
      preset={market}
      tracked={dialog === 'track'}
      close={() => setDialog(undefined)}
      done={(website, _result, submitted) => {
        setDialog(undefined)
        chosen.clear()
        openSite(website, submitted.tracked ? '/rankings' : '/datenbank', {
          ...regionParams(submitted),
          ...(submitted.tracked && { ansicht: 'keywords' }),
          kwLocation: submitted.location ?? undefined,
          zeit: search.zeit ?? '30',
        })
      }}
    />
  )
  return { actions, modal }
}

export function Table<T>({
  caption,
  rows,
  columns,
  identify,
}: {
  caption: string
  rows: T[]
  columns: Column<T>[]
  identify: (row: T) => string
}) {
  const { t } = usePage()
  return (
    <div className="dv-table">
      <DataTable
        caption={caption}
        rows={rows}
        columns={columns}
        identify={identify}
        empty={<p className="sub">{t('dvEmpty')}</p>}
      />
    </div>
  )
}
