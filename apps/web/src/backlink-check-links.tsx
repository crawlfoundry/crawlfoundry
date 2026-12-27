import { useState, type ReactNode } from 'react'
import { strongFrom, type singleLinks } from '@crawlfoundry/contracts/backlink-check'
import { linkKindOf } from '@crawlfoundry/contracts/backlinks'
import { Button, DataTable, Icon, Pager, Segments, type Column } from '@crawlfoundry/ui'
import { BackToList, Duo, useOpened } from './backlinks-duo.tsx'
import {
  Goal,
  kindText,
  LinkFacts,
  linkId,
  pathOf,
  placeText,
  Quote,
  rowName,
  shortUrl,
  StateMark,
} from './backlinks-rows.tsx'
import { useSessionPage } from './context.ts'
import { exportRows } from './delimited.ts'
import { pagerText } from './overview-pager.ts'
import { Card } from './tools-parts.tsx'

// Every link a check loaded, with its words and its place on the page beside the list.

type Row = ReturnType<typeof singleLinks>[number]
const missing = ({ status }: Row) => status !== null && status >= 400
const filters = {
  all: () => true,
  nofollow: (row: Row) => (linkKindOf(row) ?? 'follow') !== 'follow',
  missing,
  fresh: (row: Row) => row.state === 'new',
}
type Filter = keyof typeof filters
const labels = {
  all: 'tkAll',
  nofollow: 'tkNofollow',
  missing: 'tkNoTarget',
  fresh: 'tkFresh',
} as const satisfies Record<Filter, string>

export function SingleLinks({
  rows: all,
  total,
  name,
  lead,
  exportDisabled,
}: {
  rows: Row[]
  total: number
  name: string
  lead: ReactNode
  exportDisabled: boolean
}) {
  const { t, locale } = useSessionPage()
  const [filter, setFilter] = useState<Filter>('all')
  const [chosen, choose] = useState<string>()
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const rows = all.filter(filters[filter])
  const open = rows.find((row) => linkId(row) === chosen)
  const { pick, close, box } = useOpened(open && linkId(open), choose)
  // A filter that says nothing about these links is not offered. Unknown is not zero.
  const known: Record<Filter, boolean> = {
    all: true,
    nofollow: all.some((row) => row.follow !== null),
    missing: all.some((row) => row.status !== null),
    fresh: all.some((row) => row.first !== null),
  }
  const save = () =>
    exportRows(name, [
      [
        ...[t('tkFrom'), t('tkPageTitle'), t('tkTarget'), t('tkAnchor')],
        ...[t('tkAuthorityPage'), t('tkAuthorityDomain'), t('tkLinkKind'), t('tkPlace')],
        ...[t('tkSince'), t('tkSeen')],
      ],
      ...rows.map((row) => [
        ...[row.from, row.title, row.to, row.anchor, row.authority, row.domainAuthority],
        ...[kindText(row, t), placeText(row, t), row.first, row.seen],
      ]),
    ])
  return (
    <Card
      className="tk-links ln-area"
      lead={lead}
      tools={
        <>
          <Segments
            label={t('tkLinkFilter')}
            value={filter}
            change={(value) => {
              setFilter(value)
              setPage(1)
            }}
            options={(Object.keys(filters) as Filter[])
              .filter((value) => known[value])
              .map((value) => ({
                value,
                label: t(labels[value], {
                  count: all.filter(filters[value]).length.toLocaleString(locale),
                }),
              }))}
          />
          <Button
            icon="download"
            className="icon-only"
            aria-label={t('tkExport')}
            title={t('tkExport')}
            disabled={exportDisabled || !rows.length}
            onClick={save}
          />
        </>
      }
    >
      {rows.length ? (
        <Duo
          open={open && linkId(open)}
          long={size > 10}
          box={box}
          close={close}
          list={
            <>
              <div className="ln-table">
                <DataTable
                  caption={t('tkViewLinks')}
                  rows={rows}
                  columns={columns({ open, pick, t, locale })}
                  identify={linkId}
                  marked={(row) => row === open}
                  pick={(row) => pick(linkId(row))}
                  page={{ number: page, size }}
                  empty={null}
                />
              </div>
              <div className="ln-list-foot">
                {total > all.length && (
                  <span className="sub ln-stand">
                    {t('tkLinkSample', {
                      rated: all.length.toLocaleString(locale),
                      total: total.toLocaleString(locale),
                    })}
                  </span>
                )}
                <Pager
                  page={page}
                  pageSize={size}
                  total={rows.length}
                  sizes={[10, 25, 50]}
                  change={(next) => {
                    setPage(next.page)
                    setSize(next.pageSize)
                  }}
                  text={pagerText(t, locale)}
                />
              </div>
            </>
          }
          side={open && <Side row={open} close={close} key={linkId(open)} />}
        />
      ) : (
        <p className="sub">{t('tkNoLink')}</p>
      )}
    </Card>
  )
}

function columns({
  open,
  pick,
  t,
  locale,
}: {
  open: Row | undefined
  pick: (id: string) => void
} & Pick<ReturnType<typeof useSessionPage>, 't' | 'locale'>): Column<Row>[] {
  const since = (day: string | null) =>
    day
      ? new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
          Date.parse(day),
        )
      : '–'
  const text = (value: string) => (
    <span className="ln-clip" title={value}>
      {value}
    </span>
  )
  const detail = (id: string, title: string, read: (row: Row) => string): Column<Row> => ({
    ...{ id, title, sort: (row) => read(row).toLocaleLowerCase(locale) },
    display: (row) => text(read(row)),
  })
  return [
    {
      ...{ id: 'from', title: t('tkFrom'), mobile: true },
      sort: (row) => rowName(row, t).toLocaleLowerCase(locale),
      display: (row) => (
        <span className="ln-name">
          <span className="ln-name-line">
            <StateMark state={row.state} />
            <Button
              variant="link"
              className="ln-open"
              data-row={linkId(row)}
              aria-expanded={row === open}
              aria-controls={row === open ? 'ln-side' : undefined}
              onClick={() => pick(linkId(row))}
            >
              <bdi>{rowName(row, t)}</bdi>
            </Button>
          </span>
          <small className="sub">{text(shortUrl(row.from))}</small>
        </span>
      ),
    },
    // What the opened link says beside the list needs no column.
    ...(open
      ? []
      : [
          detail('anchor', t('tkAnchor'), (row) => row.anchor ?? t('tkNoText')),
          detail('kind', t('tkLinkKind'), (row) => kindText(row, t)),
          detail('place', t('tkPlace'), (row) => placeText(row, t)),
        ]),
    {
      ...{ id: 'to', title: t('tkPointsTo'), sort: (row) => pathOf(row.to) },
      display: (row) => (
        <span className="ln-two">
          <Goal row={row} code={false} />
          {missing(row) && <small className="ln-bad">{t('tkMissing')}</small>}
        </span>
      ),
    },
    {
      ...{ id: 'authority', title: t('tkAuthority'), mobile: true, numeric: true },
      sort: (row) => row.authority ?? -1,
      display: ({ authority }) => (
        <strong
          className={(authority ?? 0) >= strongFrom ? 'tl-good' : undefined}
          title={t('tkPageHint')}
        >
          {authority ?? '–'}
        </strong>
      ),
    },
    ...(open
      ? []
      : [
          {
            ...{ id: 'since', title: t('tkSince'), numeric: true },
            sort: (row: Row) => row.first ?? '',
            display: (row: Row) => <span className="sub">{since(row.first)}</span>,
          },
        ]),
  ]
}

function Side({ row, close }: { row: Row; close: () => void }) {
  const { t } = useSessionPage()
  const name = rowName(row, t)
  return (
    <section className="ln-side" id="ln-side" aria-label={name}>
      <header className="ln-side-head">
        <BackToList close={close} />
        <div className="ln-side-name">
          <h2>
            <span className="ln-clip" title={name}>
              {name}
            </span>
          </h2>
          <span className="ln-line sub">
            <bdi className="ln-clip" title={row.from}>
              {shortUrl(row.from)}
            </bdi>
          </span>
        </div>
        <div className="ln-side-acts ln-shut">
          <Button
            variant="ghost"
            icon="close"
            className="icon-only"
            title={t('close')}
            aria-label={t('close')}
            onClick={close}
          />
        </div>
      </header>
      <div className="ln-one">
        <Quote row={row} big />
        <p className="tk-goal">
          <span className="sub">{t('tkPointsTo')}</span>
          <b>
            <Goal row={row} code={false} />
          </b>
          {missing(row) && <span className="ln-bad">{t('tkMissing')}</span>}
        </p>
        <LinkFacts row={row} />
      </div>
      <footer className="ln-side-foot">
        <span className="ln-side-acts">
          <a className="btn plain" href={row.from} target="_blank" rel="noreferrer noopener">
            <Icon name="external" />
            {t('tkOpenPage')}
          </a>
        </span>
      </footer>
    </section>
  )
}
