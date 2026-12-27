import { useEffect, type ReactNode } from 'react'
import { Button, Check, DataTable, Icon, Loading, Pager, type Column } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { Duo, useOpened } from './backlinks-duo.tsx'
import { paneRows } from './backlinks-pane.tsx'
import { Quiet } from './backlinks-parts.tsx'
import { backlinkSearch } from './backlinks-state.ts'
import { pagerText } from './overview-pager.ts'

// The table of the third tab. A row opens beside it, as in the lists of links.

const pageSizes = [10, 25, 50]
type ListProps<T> = {
  caption: string
  rows: T[] | undefined
  columns: Column<T>[]
  // The columns that stay beside an opened row.
  kept: string[]
  idOf: (row: T) => string
  total: number
  sort: { column: string; descending: boolean }
  chosen: string[]
  choose: (ids: string[]) => void
  empty: ReactNode
  side: (row: T) => ReactNode
}
export const pageOf = (search: Search) => ({
  page: Math.max(1, search.page ?? 1),
  size: Number(search.blSize ?? 10),
})

// Address of this tab with the filters of its list.
export function useChange() {
  const { search, go } = usePage()
  return (patch: Partial<Search>) =>
    go(
      '/backlinks',
      backlinkSearch(search, {
        ...{ blView: 'chances', blWin: search.blWin, filter: search.filter, blSort: search.blSort },
        ...{ direction: search.direction, blText: search.blText, blSize: search.blSize },
        ...{ page: undefined, blOpen: undefined, ...patch },
      }),
      true,
    )
}

export function List<T>({
  caption,
  rows,
  columns,
  kept,
  idOf,
  total,
  sort,
  chosen,
  choose,
  empty,
  side,
}: ListProps<T>) {
  const { t, locale, search } = usePage()
  const change = useChange()
  const { blOpen } = search
  const { pick, close, box } = useOpened(blOpen)
  const open = blOpen === undefined ? undefined : rows?.find((row) => idOf(row) === blOpen)
  const { page, size } = pageOf(search)
  useEffect(() => {
    if (blOpen !== undefined && rows && !open) close()
  }, [blOpen, rows])
  if (!rows) return <Loading label={t('loading')} />
  const select: Column<T> = {
    ...{ id: 'select', title: t('b2SelectPage'), mobile: true },
    header: (
      <Check
        hiddenLabel
        label={t('b2SelectPage')}
        checked={rows.length > 0 && rows.every((row) => chosen.includes(idOf(row)))}
        change={(on) => choose(on ? rows.map(idOf) : [])}
      />
    ),
    display: (row) => (
      <Check
        hiddenLabel
        label={t('b2SelectRow', { name: idOf(row) })}
        checked={chosen.includes(idOf(row))}
        change={(on) => choose(on ? [...chosen, idOf(row)] : chosen.filter((id) => id !== idOf(row)))}
      />
    ),
  }
  const [name, ...others] = columns
  if (!name) return null
  const named: Column<T> = {
    ...name,
    display: (row) => {
      const id = idOf(row)
      return (
        <span className="ln-name">
          <Button
            variant="link"
            className="ln-open"
            data-row={id}
            aria-expanded={id === blOpen}
            aria-controls={id === blOpen ? 'ln-side' : undefined}
            onClick={() => pick(id)}
          >
            {name.display(row)}
          </Button>
        </span>
      )
    },
  }
  const enter: Column<T> = {
    ...{ id: 'go', title: '', mobile: true },
    header: <span className="sr">{t('lnDetails')}</span>,
    display: () => <Icon name="next" />,
  }
  const list = (
    <>
      <div className="ln-table">
        <DataTable<T>
          caption={caption}
          rows={rows}
          columns={
            open
              ? [select, named, ...others.filter(({ id }) => kept.includes(id))]
              : [select, named, ...others, enter]
          }
          identify={idOf}
          marked={(row) => idOf(row) === blOpen}
          pick={(row) => pick(idOf(row))}
          serverSort={{
            ...sort,
            change: (column, descending) =>
              change({ blSort: column, direction: descending ? undefined : 'asc', blOpen }),
          }}
          empty={empty}
        />
      </div>
      {rows.length > 0 && (
        <div className="ln-list-foot">
          <Pager
            page={page}
            pageSize={size}
            total={total}
            sizes={pageSizes}
            change={(next) =>
              change({
                page: next.page > 1 ? next.page : undefined,
                blSize: next.pageSize === 10 ? undefined : (String(next.pageSize) as '25'),
              })
            }
            text={pagerText(t, locale)}
          />
        </div>
      )}
    </>
  )
  return (
    <Duo
      open={open && blOpen}
      long={rows.length > paneRows}
      box={box}
      close={close}
      list={list}
      side={open && side(open)}
    />
  )
}

export const NoHit = ({ clear }: { clear: () => void }) => {
  const { t } = usePage()
  return (
    <Quiet
      title={t('lnNoHit')}
      text={t('lnNoHitText')}
      action={<Button onClick={clear}>{t('lnClear')}</Button>}
    />
  )
}
