import { useEffect, useState, type ReactNode } from 'react'
import {
  backlinkSorts,
  tableFilters,
  type BacklinkAnchorRow,
  type BacklinkDomainRow,
  type BacklinkLinkRow,
  type BacklinkPageRow,
  type BacklinkTableName,
} from '@crawlfoundry/contracts/backlinks'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  Pager,
  SelectionBar,
  type Column,
} from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { useMarketExport } from './market-export.tsx'
import { ExportBacklinks } from './backlinks-export.tsx'
import { fileCheck, type AnyBacklink } from './export-backlinks.ts'
import { NoRows, standText, TargetTools, type TargetLinks } from './backlinks-target.tsx'
import {
  foreignList,
  LinksSlot,
  SecondList,
  useRowSource,
  type SecondLinks,
} from './backlinks-second.tsx'
import { CutAddress } from './cut-address.tsx'
import { targetSearch } from './target-search.ts'
import { pagerText } from './overview-pager.ts'
import { Mark, Meter, OriginMarks } from './backlinks-charts.tsx'
import {
  authorityTone,
  backlinkSearch,
  longDay,
  number,
  spamTone,
  useBacklinks,
  type BacklinkTarget,
} from './backlinks-state.ts'

const filterLabels: Record<string, string> = {
  all: 'b2All',
  new: 'b2New',
  lost: 'b2Lost',
  strong: 'b2StrongDomains',
  spam: 'b2SpamSignal',
  follow: 'b2Follow',
  broken: 'b2Broken',
  brand: 'b2KindBrand',
  topic: 'b2KindTopic',
  url: 'b2KindUrl',
  generic: 'b2KindGeneric',
  empty: 'b2KindEmpty',
  redirect: 'b2Redirect',
}
const defaultSort = {
  domains: 'authority',
  links: 'authority',
  anchors: 'links',
  pages: 'links',
} as const
const textHint = {
  domains: 'b2FindDomain',
  links: 'b2FindLink',
  anchors: 'b2FindAnchor',
  pages: 'b2FindPage',
} as const

const short = (url: string) => {
  const parsed = URL.parse(url)
  return parsed
    ? parsed.hostname.replace(/^www\./u, '') + (parsed.pathname === '/' ? '' : parsed.pathname)
    : url
}
const pathOf = (url: string) => URL.parse(url)?.pathname ?? url
const stateMark = (state: 'active' | 'new' | 'lost') => (state === 'active' ? 'active' : state)

export function StateBadge({ state }: { state: 'active' | 'new' | 'lost' }) {
  const { t } = usePage()
  return (
    <span className={'bl2-state ' + state}>
      <Mark kind={stateMark(state)} />
      {t(state === 'new' ? 'b2New' : state === 'lost' ? 'b2Lost' : 'b2Active')}
    </span>
  )
}
function Authority({ value, sub }: { value: number | null; sub?: string | undefined }) {
  if (value === null) return <span className="bl2-nil">–</span>
  return (
    <span className="bl2-authority">
      <span className="bl2-authority-line">
        <b className={'bl2-num ' + authorityTone(value)}>{value}</b>
        <Meter value={value} tone={authorityTone(value)} />
      </span>
      {sub && <span className="sub">{sub}</span>}
    </span>
  )
}
function Attribute({ row }: { row: BacklinkLinkRow }) {
  const { t } = usePage()
  const name = row.attributes[0] ?? (row.follow === false ? 'nofollow' : row.follow ? 'follow' : null)
  const place = [
    row.type && t(('b2Type_' + row.type) as 'b2Type_text'),
    row.position && t(('b2Pos_' + row.position) as 'b2Pos_content'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span className="bl2-authority">
      {name ? <span className={'bl2-attr ' + name}>{name}</span> : <span className="bl2-nil">–</span>}
      {place && <span className="sub">{place}</span>}
    </span>
  )
}

// A phone shows the name and the main number of a row. The other values stand below
// the name, unless the row opens a detail that has them.
export function phoneColumns<T>(columns: Column<T>[], main: string, opens = false): Column<T>[] {
  const [name, ...others] = columns
  if (!name) return columns
  const below = others.filter((column) => column.id !== main)
  return [
    {
      ...name,
      mobile: true,
      display: (row) => (
        <>
          {name.display(row)}
          {!opens && (
            <span className="bl2-phone sub">
              {below.map((column) => (
                <span key={column.id}>
                  {column.title} {column.display(row)}
                </span>
              ))}
            </span>
          )}
        </>
      ),
    },
    ...others.map((column) => (column.id === main ? { ...column, mobile: true } : column)),
  ]
}

// One list of the situation with server-side sort, filters and pages.
export function BacklinkList({
  target,
  table,
  withheld,
  links,
  second,
  header,
  openDomain,
  openLink,
}: {
  target: BacklinkTarget
  table: BacklinkTableName
  // The list is saved, but may not be shown right now.
  withheld: boolean
  // The lists fetched for the chosen part of the domain.
  links: TargetLinks
  // The same lists of the second supplier, once there are two.
  second?: SecondLinks | undefined
  // The page head around the export button of this list.
  header: (output?: ReactNode) => ReactNode
  openDomain: (domain: string) => void
  openLink: (row: BacklinkLinkRow) => void
}) {
  const { t, locale, search, go } = usePage()
  const api = useBacklinks()
  const { part } = target
  const filters = tableFilters(table, part)
  const filter = filters.includes(search.filter ?? '') ? (search.filter as string) : 'all'
  const sort = (backlinkSorts[table] as readonly string[]).includes(search.blSort ?? '')
    ? (search.blSort as string)
    : defaultSort[table]
  const descending = search.direction !== 'asc'
  const size = Number(search.blSize ?? 25) as 10 | 25 | 50 | 100
  const page = Math.max(1, search.page ?? 1)
  const [text, setText] = useState(search.blText ?? '')
  const [chosen, setChosen] = useState<string[]>([])
  useEffect(() => setText(search.blText ?? ''), [search.blText])
  useEffect(() => setChosen([]), [table, filter, sort, descending, page, size, search.blText])
  const change = (patch: Parameters<typeof backlinkSearch>[1]) =>
    go(
      '/backlinks',
      backlinkSearch(search, {
        blTable: table,
        filter,
        blSort: sort,
        direction: descending ? undefined : 'asc',
        blSize: search.blSize,
        blText: search.blText,
        page: undefined,
        ...patch,
      }),
      true,
    )
  useEffect(() => {
    if (text === (search.blText ?? '')) return
    const timer = window.setTimeout(() => change({ blText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  const request = {
    domain: target.domain,
    span: target.span,
    ...(target.at && { at: target.at }),
    ...(part && { target: part }),
    table,
    filter,
    sort,
    descending,
    text: search.blText ?? '',
  }
  // A newly fetched or deleted list of the part changes the rows.
  const saved = links.documents.map((d) => d.id).join()
  const query = useSiteQuery(['backlinks-table', request, saved, page, size], (signal) =>
    api.table({ ...request, page, size }, signal),
  )
  const data = query.data
  const sourceOf = useRowSource(second, table, data?.date)
  const foreign = foreignList(second, table)
  // A list fetched for a part names no lost link.
  const shownFilters = data?.fetched ? filters.filter((id) => id !== 'lost') : filters
  const shownFilter = shownFilters.includes(filter) ? filter : 'all'
  const [exporting, setExporting] = useState<'head' | 'picked'>()
  const copy = useMarketExport([data?.date, chosen])
  const toolbar = (
    <div className="table-filters compact bl2-tools">
      <div className="table-filter-row" role="group" aria-label={t('b2Filters')}>
        <span className="bl2-search">
          <Field
            type="search"
            label={t(textHint[table])}
            placeholder={t(textHint[table])}
            value={text}
            change={setText}
          />
        </span>
        <span className="table-quick" role="group" aria-label={t('b2Filters')}>
          {(foreign ? [] : shownFilters).map((id) => (
            <Button
              key={id}
              variant="ghost"
              className="table-chip"
              aria-pressed={id === shownFilter}
              onClick={() => change({ filter: id === 'all' ? undefined : id })}
            >
              {id !== 'all' && ['new', 'lost', 'spam'].includes(id) && <Mark kind={id as 'new'} />}
              {t(filterLabels[id] as 'b2All')}
              {data?.counts[id] !== undefined && <b>{number(data.counts[id], locale)}</b>}
            </Button>
          ))}
        </span>
        <span className="table-filter-end sub bl2-stand">
          {data && !foreign && standText(data, part, t, locale)}
        </span>
        {data && <TargetTools data={data} target={target} links={links} />}
      </div>
      <LinksSlot second={second} table={table} />
    </div>
  )
  if (foreign)
    return (
      <>
        {header()}
        <SecondList key={table} {...foreign} {...{ text, toolbar }} />
      </>
    )
  if (query.isError)
    return (
      <>
        {header()}
        <LoadProblem query={query} />
      </>
    )
  const rows: AnyBacklink[] = data?.rows ?? []
  const cellText = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : Array.isArray(value)
        ? value.map(cellText).join(' ')
        : ''
  const keyOf = (row: unknown) => {
    const r = row as Record<string, unknown>
    // Several links can share an address whose path is not stored.
    const twin = r.fromCut || r.toCut ? '>' + (rows as unknown[]).indexOf(row) : ''
    return table === 'links'
      ? cellText(r.from) + '>' + cellText(r.to) + twin
      : cellText(table === 'domains' ? r.domain : table === 'pages' ? r.url : r.anchor)
  }
  const pageChosen = rows.length > 0 && rows.every((row) => chosen.includes(keyOf(row)))
  const select: Column<unknown> = {
    id: 'select',
    title: t('b2SelectPage'),
    mobile: true,
    header: (
      <Check
        hiddenLabel
        label={t('b2SelectPage')}
        checked={pageChosen}
        change={(on) => setChosen(on ? rows.map(keyOf) : [])}
      />
    ),
    display: (row) => (
      <Check
        hiddenLabel
        label={t('b2SelectRow', { name: keyOf(row) })}
        checked={chosen.includes(keyOf(row))}
        change={(on) => setChosen(on ? [...chosen, keyOf(row)] : chosen.filter((k) => k !== keyOf(row)))}
      />
    ),
  }
  const sortable = () => 0
  const col = <T,>(
    id: string,
    title: string,
    display: (row: T) => React.ReactNode,
    numeric = false,
  ): Column<T> => ({
    id,
    title,
    display,
    numeric,
    ...((backlinkSorts[table] as readonly string[]).includes(id) && {
      sort: sortable,
      sortLabel: t('b2SortBy', { column: title }),
    }),
  })
  const day = (value: string | null) => (value ? longDay(value, locale) : '–')
  const columns = {
    domains: [
      col<BacklinkDomainRow>('domain', t('b2Domain'), (row) => (
        <Button variant="link" className="bl2-cell-link" onClick={() => openDomain(row.domain)}>
          <bdi>{row.domain}</bdi>
        </Button>
      )),
      ...(rows.some((row) => (row as BacklinkDomainRow).origins)
        ? [
            col<BacklinkDomainRow>('origins', t('b3Sources'), (row) =>
              row.origins ? <OriginMarks origins={row.origins} /> : null,
            ),
          ]
        : []),
      col<BacklinkDomainRow>('authority', t('b2Authority'), (row) =>
        sourceOf(row, 'authority', row.authority, <Authority value={row.authority} />),
      ),
      col<BacklinkDomainRow>(
        'links',
        t('b2Links'),
        (row) => (
          <span className="bl2-authority">
            {sourceOf(
              row,
              'links',
              row.links,
              <b className="bl2-num">{row.links === null ? '–' : number(row.links, locale)}</b>,
            )}
            {row.nofollow !== null && (
              <span className="sub">
                {t('b2NofollowCount', { count: number(row.nofollow, locale) })}
              </span>
            )}
          </span>
        ),
        true,
      ),
      col<BacklinkDomainRow>('first', t('b2FirstSeen'), (row) => day(row.first)),
      // The saved links behind a folder or page name neither a spam value nor a state.
      ...(part
        ? []
        : [
            col<BacklinkDomainRow>('spam', t('b2SpamScore'), (row) =>
              row.spam === null ? (
                <span className="bl2-nil">–</span>
              ) : (
                <span className={'bl2-num ' + spamTone(row.spam)}>
                  {spamTone(row.spam) === 'bad' && <Mark kind="spam" />} {row.spam}
                </span>
              ),
            ),
            col<BacklinkDomainRow>('state', t('b2State'), (row) => <StateBadge state={row.state} />),
          ]),
    ],
    links: [
      col<BacklinkLinkRow>('from', t('b2FromPage'), (row) => (
        <Button variant="link" className="bl2-cell-link bl2-two" onClick={() => openLink(row)}>
          <span>{row.title ?? short(row.from)}</span>
          {row.fromCut ? (
            <CutAddress host={short(row.from)} />
          ) : (
            <span className="sub">{short(row.from)}</span>
          )}
        </Button>
      )),
      col<BacklinkLinkRow>('anchor', t('b2Anchor'), (row) => (
        <span className="bl2-clip">
          {row.anchor ?? (
            <span className="sub">{t(row.type === 'image' ? 'b2ImageNoText' : 'b2NoText')}</span>
          )}
        </span>
      )),
      col<BacklinkLinkRow>('to', t('b2ToPage'), (row) =>
        row.toCut ? <CutAddress /> : <code className="bl2-path">{pathOf(row.to)}</code>,
      ),
      col<BacklinkLinkRow>('authority', t('b2Authority'), (row) =>
        sourceOf(
          row,
          'authority',
          row.authority,
          <Authority
            value={row.authority}
            sub={
              row.domainAuthority === null
                ? undefined
                : t('b2DomainValue', { value: row.domainAuthority })
            }
          />,
        ),
      ),
      col<BacklinkLinkRow>('attribute', t('b2KindPlace'), (row) => <Attribute row={row} />),
      col<BacklinkLinkRow>('first', t('b2FirstLast'), (row) => (
        <span className="bl2-authority">
          <span>{day(row.first)}</span>
          {row.seen && (
            <span className="sub">{t('b2LastSeen', { date: longDay(row.seen, locale) })}</span>
          )}
        </span>
      )),
      col<BacklinkLinkRow>('status', t('b2State'), (row) =>
        row.status !== null && row.status >= 400 ? (
          <span className="bl2-state lost">
            <Mark kind="lost" /> {row.status}
          </span>
        ) : (
          <StateBadge state={row.state} />
        ),
      ),
    ],
    anchors: [
      col<BacklinkAnchorRow>('anchor', t('b2Anchor'), (row) => (
        <span className="bl2-clip">{row.anchor ?? <span className="sub">{t('b2NoText')}</span>}</span>
      )),
      col<BacklinkAnchorRow>('kind', t('b2AnchorKind'), (row) => (
        <span>{t(('b2Kind' + row.kind[0]!.toUpperCase() + row.kind.slice(1)) as 'b2KindBrand')}</span>
      )),
      col<BacklinkAnchorRow>(
        'links',
        t('b2Links'),
        (row) => sourceOf(row, 'links', row.links, number(row.links, locale)),
        true,
      ),
      col<BacklinkAnchorRow>(
        'domains',
        t('b2Domains'),
        (row) => (row.domains === null ? '–' : number(row.domains, locale)),
        true,
      ),
      col<BacklinkAnchorRow>(
        'nofollow',
        t('b2Nofollow'),
        (row) => (row.nofollow === null ? '–' : number(row.nofollow, locale)),
        true,
      ),
      col<BacklinkAnchorRow>('first', t('b2FirstSeen'), (row) => day(row.first)),
    ],
    pages: [
      col<BacklinkPageRow>('url', t('b2TargetPage'), (row) => (
        <a className="bl2-cell-link" href={row.url} target="_blank" rel="noreferrer noopener">
          <code className="bl2-path">{pathOf(row.url)}</code>
        </a>
      )),
      col<BacklinkPageRow>('links', t('b2Links'), (row) => number(row.links, locale), true),
      col<BacklinkPageRow>(
        'domains',
        t('b2Domains'),
        (row) => (row.domains === null ? '–' : number(row.domains, locale)),
        true,
      ),
      col<BacklinkPageRow>(
        'nofollow',
        t('b2Nofollow'),
        (row) => (row.nofollow === null ? '–' : number(row.nofollow, locale)),
        true,
      ),
      col<BacklinkPageRow>('first', t('b2FirstSeen'), (row) => day(row.first)),
      col<BacklinkPageRow>('status', t('b2HttpStatus'), (row) =>
        row.status === null ? (
          <span className="bl2-nil">–</span>
        ) : (
          <span
            className={'bl2-code ' + (row.status >= 400 ? 'bad' : row.status >= 300 ? 'warn' : 'good')}
          >
            {row.status >= 400 ? <Mark kind="lost" /> : row.status >= 300 ? <Mark kind="spam" /> : null}
            {row.status}
          </span>
        ),
      ),
    ],
  }[table] as Column<unknown>[]
  const picked = rows.filter((row) => chosen.includes(keyOf(row)))
  // Addresses alone, one per line. They need the same check as a file.
  function copyAddresses() {
    if (!data) return
    const text = picked
      // An address without its path would lead to another page.
      .filter((row) => !('from' in row && row.fromCut))
      .map((row) =>
        'from' in row ? row.from : 'domain' in row ? row.domain : 'url' in row ? row.url : row.anchor,
      )
      .join('\n')
    copy.run({
      checks: fileCheck(data, part),
      write: () => {
        navigator.clipboard.writeText(text).catch(() => undefined)
      },
    })
  }
  return (
    <>
      {header(
        !!(data?.total || data?.excerpt) && (
          <Button icon="download" onClick={() => setExporting('head')}>
            {t('klExport')}
          </Button>
        ),
      )}
      {exporting && data && (
        <ExportBacklinks
          target={target}
          query={request}
          data={data}
          picked={picked}
          fromSelection={exporting === 'picked'}
          filtered={shownFilter !== 'all' || !!search.blText}
          close={() => setExporting(undefined)}
        />
      )}
      <section className="panel bl2-table" aria-label={t(('b2Table_' + table) as 'b2Table_domains')}>
        {toolbar}
        {copy.problem}
        {!data ? (
          <Loading label={t('loading')} />
        ) : (
          <>
            <DataTable<unknown>
              caption={t(('b2Table_' + table) as 'b2Table_domains')}
              rows={rows}
              columns={[
                select,
                ...phoneColumns(columns, defaultSort[table], table === 'domains' || table === 'links'),
              ]}
              identify={keyOf}
              empty={
                <NoRows
                  data={data}
                  part={part}
                  withheld={withheld}
                  columns={columns.map((c) => c.title)}
                  whole={() => change({ ...targetSearch(undefined), filter: undefined })}
                  aim={links.aimOf(table)}
                  buy={links.buy}
                />
              }
              serverSort={{
                column: sort,
                descending,
                change: (column, desc) =>
                  change({ blSort: column, direction: desc ? undefined : 'asc' }),
              }}
            />
            {data.excerpt && (
              <p className="sub bl2-excerpt">
                {t('b2ExcerptNote', {
                  shown: number(data.loaded ?? data.counts.all ?? 0, locale),
                  stored: number(data.excerpt.rows, locale),
                })}
              </p>
            )}
            <Pager
              page={data.page}
              pageSize={size}
              total={data.total}
              sizes={[10, 25, 50, 100]}
              change={(next) =>
                change({
                  page: next.page > 1 ? next.page : undefined,
                  blSize: next.pageSize === 25 ? undefined : (String(next.pageSize) as '10'),
                })
              }
              text={pagerText(t, locale)}
            />
          </>
        )}
        {picked.length > 0 && (
          <SelectionBar
            label={t('b2Selection')}
            count={t('b2Selected', { count: number(picked.length, locale) })}
            actions={[
              {
                id: 'copy',
                label: t('b2Copy'),
                short: t('b2Copy'),
                icon: 'copy',
                priority: 2,
                disabled: copy.pending,
                run: copyAddresses,
              },
              {
                id: 'export',
                label: t('klExportSelected'),
                short: t('klExport'),
                icon: 'download',
                priority: 1,
                run: () => setExporting('picked'),
              },
            ]}
            close={() => setChosen([])}
            closeLabel={t('close')}
            moreLabel={t('b2More')}
          />
        )}
      </section>
    </>
  )
}

// ---------------------------------------------------------------- details

function Fact({
  label,
  children,
  foot,
}: {
  label: string
  children: React.ReactNode
  foot?: React.ReactNode
}) {
  return (
    <div className="bl2-fact">
      <span className="bl2-fact-label">{label}</span>
      <span className="bl2-fact-value">{children}</span>
      {foot && <span className="sub">{foot}</span>}
    </div>
  )
}

export function LinkDetail({
  row,
  close,
  narrow,
}: {
  row: BacklinkLinkRow
  close: () => void
  narrow: (text: string) => void
}) {
  const { t, locale } = usePage()
  const attribute = row.attributes[0] ?? (row.follow === false ? 'nofollow' : 'follow')
  const authorityStep = (value: number | null) =>
    value === null
      ? undefined
      : t(
          authorityTone(value) === 'good'
            ? 'b2KeepLink'
            : authorityTone(value) === 'warn'
              ? 'b2KeepTarget'
              : 'b2CheckValue',
        )
  return (
    <Dialog title={row.title ?? short(row.from)} close={close} closeLabel={t('close')} dismissible>
      <div className="bl2-detail">
        <div className="bl2-detail-head">
          <span className="sub bl2-clip">{short(row.from)}</span>
          <StateBadge state={row.state} />
        </div>
        <div className="bl2-flow">
          <div className="bl2-flow-end">
            <span className="sub">
              {t('b2FromPage')}
              {row.authority !== null && ' · ' + t('b2AuthorityValue', { value: row.authority })}
            </span>
            <strong className="bl2-clip">{short(row.from)}</strong>
          </div>
          <span className="bl2-flow-anchor">
            {row.anchor ?? t(row.type === 'image' ? 'b2ImageNoText' : 'b2NoText')}
          </span>
          <div className="bl2-flow-end">
            <span className="sub">
              {t('b2ToPage')}
              {row.status !== null && (
                <span
                  className={
                    'bl2-code ' + (row.status >= 400 ? 'bad' : row.status >= 300 ? 'warn' : 'good')
                  }
                >
                  {' '}
                  {row.status}
                </span>
              )}
            </span>
            {row.toCut ? <CutAddress /> : <code className="bl2-path">{pathOf(row.to)}</code>}
          </div>
        </div>
        {(row.before || row.after) && (
          <blockquote className="bl2-context">
            … {row.before} <mark>{row.anchor ?? ''}</mark> {row.after} …
          </blockquote>
        )}
        <div className="bl2-facts two">
          <Fact label={t('b2PageAuthority')} foot={authorityStep(row.authority)}>
            {row.authority === null ? (
              '–'
            ) : (
              <>
                <b className={'bl2-num ' + authorityTone(row.authority)}>{row.authority}</b>{' '}
                <Meter value={row.authority} tone={authorityTone(row.authority)} />
              </>
            )}
          </Fact>
          <Fact label={t('b2DomainAuthority')} foot={authorityStep(row.domainAuthority)}>
            {row.domainAuthority === null ? (
              '–'
            ) : (
              <>
                <b className={'bl2-num ' + authorityTone(row.domainAuthority)}>{row.domainAuthority}</b>{' '}
                <Meter value={row.domainAuthority} tone={authorityTone(row.domainAuthority)} />
              </>
            )}
          </Fact>
        </div>
        <div className="bl2-facts four">
          <Fact
            label={t('b2Attribute')}
            foot={t(attribute === 'follow' ? 'b2PassesAuthority' : 'b2PassesLittle')}
          >
            <span className={'bl2-attr ' + attribute}>{attribute}</span>
          </Fact>
          <Fact label={t('b2LinkType')}>
            {row.type ? t(('b2Type_' + row.type) as 'b2Type_text') : '–'}
          </Fact>
          <Fact
            label={t('b2Position')}
            foot={
              row.outbound === null
                ? undefined
                : t('b2Outbound', { count: number(row.outbound, locale) })
            }
          >
            {row.position ? t(('b2Pos_' + row.position) as 'b2Pos_content') : '–'}
          </Fact>
          <Fact
            label={t('b2SpamScore')}
            foot={
              row.spam === null
                ? undefined
                : t(
                    spamTone(row.spam) === 'bad'
                      ? 'b2Suspicious'
                      : spamTone(row.spam) === 'warn'
                        ? 'b2Watch'
                        : 'b2Unremarkable',
                  )
            }
          >
            {row.spam === null ? (
              '–'
            ) : (
              <>
                {spamTone(row.spam) === 'bad' && <Mark kind="spam" />} <b>{row.spam}</b>
              </>
            )}
          </Fact>
        </div>
        <div className="bl2-timeline">
          <span>
            <Mark kind="new" /> {t('b2FirstSeen')} <b>{row.first ? longDay(row.first, locale) : '–'}</b>
          </span>
          <span className="bl2-timeline-line" aria-hidden="true" />
          <span>
            {t('b2LastConfirmed')} <b>{row.seen ? longDay(row.seen, locale) : '–'}</b>
          </span>
        </div>
        <div className="bl2-detail-actions">
          <Button onClick={() => narrow(URL.parse(row.from)?.hostname ?? row.from)}>
            {t('b2OnlySource')}
          </Button>
          {!row.toCut && <Button onClick={() => narrow(pathOf(row.to))}>{t('b2OnlyTarget')}</Button>}
          {!row.fromCut && (
            <a className="btn primary" href={row.from} target="_blank" rel="noreferrer noopener">
              <Icon name="external" />
              {t('b2OpenSource')}
            </a>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export function DomainDetail({
  target,
  domain,
  close,
  links,
  check,
}: {
  target: BacklinkTarget
  domain: string
  close: () => void
  links: (domain: string) => void
  check: (domain: string) => void
}) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const base = {
    domain: target.domain,
    span: target.span,
    ...(target.at && { at: target.at }),
    ...(target.part && { target: target.part }),
    text: domain,
    page: 1,
  }
  const query = useSiteQuery(
    ['backlinks-domain', target.domain, target.span, target.at ?? null, target.part ?? null, domain],
    async (signal) => {
      const [domains, linkRows] = await Promise.all([
        api.table({ ...base, table: 'domains', size: 10 }, signal),
        api.table({ ...base, table: 'links', size: 10, sort: 'authority' }, signal),
      ])
      return { domains, links: linkRows }
    },
  )
  const row =
    query.data?.domains.table === 'domains'
      ? query.data.domains.rows.find((r) => r.domain === domain)
      : undefined
  const list =
    query.data?.links.table === 'links'
      ? query.data.links.rows.filter((r) =>
          URL.parse(r.from)
            ?.hostname.replace(/^www\./u, '')
            .endsWith(domain),
        )
      : []
  return (
    <Dialog title={domain} close={close} closeLabel={t('close')} dismissible>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !query.data ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="bl2-detail">
          <div className="bl2-detail-head">
            <span className="sub">
              {t('b2ReferringDomain')}
              {row?.origins && (
                <span className="bl2-phone">
                  <OriginMarks origins={row.origins} />
                </span>
              )}
            </span>
            {row && !target.part && <StateBadge state={row.state} />}
          </div>
          {row ? (
            <div className="bl2-facts four">
              <Fact
                label={t('b2DomainAuthority')}
                foot={
                  row.authority === null
                    ? undefined
                    : t(
                        authorityTone(row.authority) === 'good'
                          ? 'b2KeepLink'
                          : authorityTone(row.authority) === 'warn'
                            ? 'b2KeepTarget'
                            : 'b2CheckValue',
                      )
                }
              >
                {row.authority === null ? (
                  '–'
                ) : (
                  <>
                    <b className={'bl2-num ' + authorityTone(row.authority)}>{row.authority}</b>
                  </>
                )}
              </Fact>
              <Fact
                label={t('b2Links')}
                foot={
                  row.nofollow === null
                    ? undefined
                    : t('b2NofollowCount', { count: number(row.nofollow, locale) })
                }
              >
                <b>{row.links === null ? '–' : number(row.links, locale)}</b>
              </Fact>
              <Fact label={t('b2FirstSeen')}>{row.first ? longDay(row.first, locale) : '–'}</Fact>
              <Fact
                label={t('b2SpamScore')}
                foot={
                  row.spam === null
                    ? undefined
                    : t(
                        spamTone(row.spam) === 'bad'
                          ? 'b2Suspicious'
                          : spamTone(row.spam) === 'warn'
                            ? 'b2Watch'
                            : 'b2Unremarkable',
                      )
                }
              >
                {row.spam === null ? (
                  '–'
                ) : (
                  <>
                    {spamTone(row.spam) === 'bad' && <Mark kind="spam" />} <b>{row.spam}</b>
                  </>
                )}
              </Fact>
            </div>
          ) : (
            <p className="sub">{t('b2DomainNotListed')}</p>
          )}
          {list.length > 0 && (
            <ul className="bl2-domain-links">
              {list.slice(0, 6).map((link, index) => (
                // Links without a stored path can share both addresses.
                <li key={link.from + link.to + index}>
                  <span className="bl2-clip">{link.anchor ?? t('b2NoText')}</span>
                  {link.toCut ? <CutAddress /> : <code className="bl2-path">{pathOf(link.to)}</code>}
                  <span className="sub">
                    {link.attributes[0] ?? (link.follow === false ? 'nofollow' : 'follow')}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="bl2-detail-actions">
            {query.data.links.date && <Button onClick={() => links(domain)}>{t('b2AllLinksOf')}</Button>}
            <Button onClick={() => check(domain)}>{t('b2CheckDomain')}</Button>
            <a
              className="btn primary"
              href={'https://' + domain}
              target="_blank"
              rel="noreferrer noopener"
            >
              <Icon name="external" />
              {t('b2OpenSite')}
            </a>
          </div>
        </div>
      )}
    </Dialog>
  )
}
