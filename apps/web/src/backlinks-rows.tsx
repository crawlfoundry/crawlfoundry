import { Fragment, type ReactNode } from 'react'
import {
  backlinkSorts,
  linkKindOf,
  type BacklinkAnchorRow,
  type BacklinkDomainRow,
  type BacklinkLinkRow,
  type BacklinkPageRow,
  type BacklinkTableName,
  type LinkKind,
  type LinkPlace,
  type LinkState,
} from '@crawlfoundry/contracts/backlinks'
import { Button, Icon, Share, type Column } from '@crawlfoundry/ui'
import { usePage, useSessionPage } from './context.ts'
import { Mark, Meter, OriginMarks } from './backlinks-charts.tsx'
import type { useRowSource } from './backlinks-second.tsx'
import {
  authorityTone,
  longDay,
  number,
  shortDay,
  spamTone,
  type SearchPage,
} from './backlinks-state.ts'
import { CutAddress } from './cut-address.tsx'
import type { Locale, Translate } from './messages.ts'

// The rows of the four link lists: their names, cells and columns.

export type PanePage = Omit<BacklinkPageRow, 'links'> & { links: number | null }
export type AnyRow = BacklinkDomainRow | BacklinkLinkRow | BacklinkAnchorRow | BacklinkPageRow

export const kindLabels = {
  follow: 'lnKindFollow',
  nofollow: 'lnKindNofollow',
  ugc: 'lnKindUgc',
  sponsored: 'lnKindSponsored',
} as const satisfies Record<LinkKind, string>
export const kindTints: Record<LinkKind, string> = {
  follow: 'good',
  nofollow: 'none',
  ugc: 'info',
  sponsored: 'warn',
}
export const placeLabels = {
  content: 'b2Pos_content',
  footer: 'b2Pos_footer',
  sidebar: 'b2Pos_sidebar',
  navigation: 'b2Pos_navigation',
  header: 'b2Pos_header',
  other: 'b2Pos_other',
  unknown: 'lnPlaceUnknown',
} as const satisfies Record<LinkPlace, string>
export const anchorLabels = {
  brand: 'b2KindBrand',
  topic: 'b2KindTopic',
  url: 'lnKindAddress',
  generic: 'b2KindGeneric',
  empty: 'b2KindEmpty',
} as const

export const shortUrl = (url: string) => {
  const parsed = URL.parse(url)
  return parsed
    ? parsed.hostname.replace(/^www\./u, '') + (parsed.pathname === '/' ? '' : parsed.pathname)
    : url
}
export const pathOf = (url: string) => {
  const parsed = URL.parse(url)
  return parsed ? parsed.pathname + parsed.search : url
}
export const linkId = (row: { from: string; to: string }) => row.from + ' ' + row.to
// What stands in the address for an open row (blOpen).
export const rowId = (row: AnyRow) =>
  'from' in row
    ? linkId(row)
    : 'domain' in row
      ? row.domain
      : 'url' in row
        ? row.url
        : (row.anchor ?? '')
export const rowName = (row: AnyRow | PanePage, t: Translate) =>
  'from' in row
    ? (row.title ?? shortUrl(row.from))
    : 'domain' in row
      ? row.domain
      : 'url' in row
        ? pathOf(row.url)
        : (row.anchor ?? t('b2NoText'))

export function StateMark({ state, title }: { state: LinkState; title?: string | undefined }) {
  const { t } = usePage()
  if (state === 'active') return null
  const label = title ?? t(state === 'new' ? 'b2New' : 'b2Lost')
  return (
    <span className="ln-state" title={label}>
      <Mark kind={state} />
      <span className="sr">{label}</span>
    </span>
  )
}
export function Strength({ value }: { value: number | null }) {
  if (value === null) return <span className="bl2-nil">–</span>
  const tone = authorityTone(value)
  return (
    <span className="ln-strength">
      <b className={'bl2-num ' + tone}>{value}</b>
      <Meter value={value} tone={tone} />
    </span>
  )
}
export function Spam({ value }: { value: number | null }) {
  return value === null ? (
    <span className="bl2-nil">–</span>
  ) : (
    <b className={'bl2-num ' + spamTone(value)}>{value}</b>
  )
}
// The share of a value in the largest of its list.
function Part({ value, most, children }: { value: number; most: number; children: ReactNode }) {
  return (
    <span className="ln-part">
      <b className="bl2-num">{children}</b>
      <span className="ln-part-bar" aria-hidden="true">
        <Share value={Math.max(2, (100 * value) / Math.max(1, most))} />
      </span>
    </span>
  )
}
// Normal links before those that pass on little.
function Mix({ links, nofollow }: { links: number | null; nofollow: number | null }) {
  const { t, locale } = usePage()
  if (links === null || nofollow === null) return <span className="bl2-nil">–</span>
  const normal = Math.max(0, links - nofollow)
  const label = t('lnMix', { normal: number(normal, locale), nofollow: number(nofollow, locale) })
  return (
    <span className="ln-mix" role="img" aria-label={label} title={label}>
      {normal > 0 && <Share size="grow" value={normal} className="ln-t-good" />}
      {nofollow > 0 && <Share size="grow" value={nofollow} className="ln-t-none" />}
    </span>
  )
}
export function kindText(row: BacklinkLinkRow, t: Translate) {
  const kind = linkKindOf(row)
  return kind ? t(kindLabels[kind]) : '–'
}
export const placeText = (row: BacklinkLinkRow, t: Translate) =>
  row.type === 'redirect' ? t('b2Type_redirect') : t(placeLabels[row.position ?? 'unknown'])

export function Goal({
  row,
  code = true,
}: {
  row: Pick<BacklinkLinkRow, 'to' | 'toCut' | 'status'>
  // Off where the words beside it say that the page is missing.
  code?: boolean
}) {
  const { t } = useSessionPage()
  if (row.toCut) return <CutAddress />
  const broken = row.status !== null && row.status >= 400
  return (
    <span
      className={'ln-goal' + (broken ? ' ln-bad' : '')}
      title={broken ? t('lnGoalBroken', { status: row.status! }) : pathOf(row.to)}
    >
      {pathOf(row.to)}
      {broken && code && ` (${String(row.status)})`}
    </span>
  )
}
// The words around the link with its text marked.
export function Quote({ row, big = false }: { row: BacklinkLinkRow; big?: boolean }) {
  const { t } = useSessionPage()
  const text = row.anchor ?? t(row.type === 'image' ? 'b2ImageNoText' : 'b2NoText')
  return (
    <p className={'ln-quote' + (big ? ' big' : '')}>
      {row.before} <mark>{text}</mark> {row.after}
    </p>
  )
}

// What is known about one link.
export function LinkFacts({ row }: { row: BacklinkLinkRow }) {
  const { t, locale } = useSessionPage()
  const day = (value: string | null) => (value ? longDay(value, locale) : '–')
  const land =
    row.country && new Intl.DisplayNames(locale, { type: 'region' }).of(row.country.toUpperCase())
  const facts: [string, ReactNode, string?][] = [
    [t('lnAuthorityPage'), <Strength key="p" value={row.authority} />],
    [t('lnAuthorityDomain'), <Strength key="d" value={row.domainAuthority} />],
    [t('lnOutbound'), row.outbound === null ? '–' : number(row.outbound, locale), t('lnOutboundHint')],
    [t('lnKind'), kindText(row, t)],
    [t('lnPlace'), placeText(row, t)],
    [t('b2FirstSeen'), day(row.first)],
    [t('lnLastSeen'), day(row.seen)],
    [t('lnLand'), land || '–'],
  ]
  return (
    <dl className="ln-facts">
      {facts.map(([label, value, title]) => (
        <div key={label} title={title}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

// A name that needs two lines breaks before a dot or after a hyphen, never inside a word.
export const HostName = ({ name }: { name: string }) => (
  <bdi>
    {name.split(/(?=\.)/).map((part, i) => (
      <Fragment key={i}>
        {i > 0 && <wbr />}
        {part}
      </Fragment>
    ))}
  </bdi>
)

type RowTools = {
  open: string | undefined
  pick: (row: AnyRow) => void
  // What stands below a domain whose single links were not fetched, such as their price.
  missing: (row: BacklinkDomainRow) => ReactNode
  verdict: (row: BacklinkLinkRow) => ReactNode
  sourceOf: ReturnType<typeof useRowSource>
  // Own pages with their clicks at Google.
  clicks: (url: string) => SearchPage | undefined
}
const sources = { search: 'lnFromSearch', visits: 'lnFromVisits' } as const

function Name({
  row,
  tools,
  lead,
  star,
  children,
}: {
  row: AnyRow
  tools: Pick<RowTools, 'open' | 'pick'>
  lead?: ReactNode
  star?: boolean
  children?: ReactNode
}) {
  const { t } = usePage()
  const open = tools.open === rowId(row)
  return (
    <span className="ln-name">
      <span className="ln-name-line">
        {lead}
        <Button
          variant="link"
          className="ln-open"
          data-row={rowId(row)}
          aria-expanded={open}
          aria-controls={open ? 'ln-side' : undefined}
          onClick={() => tools.pick(row)}
        >
          <HostName name={rowName(row, t)} />
        </Button>
        {star && (
          <span className="ln-star" title={t('lnImportant')}>
            <Icon name="star" />
            <span className="sr">{t('lnImportant')}</span>
          </span>
        )}
      </span>
      {children && <small className="sub">{children}</small>}
    </span>
  )
}

function DomainSub({ row, missing }: { row: BacklinkDomainRow; missing: RowTools['missing'] }) {
  const { t } = usePage()
  const { saved, origins } = row
  if (saved)
    return (
      <>
        <Icon name="right" />
        {saved.cut ? <CutAddress /> : <span className="ln-clip">{pathOf(saved.target)}</span>}
        {saved.targets > 1 && <span>+{saved.targets - 1}</span>}
      </>
    )
  const other = origins && !origins.includes('links') && origins[0]
  if (other && other !== 'links') return t(sources[other])
  return saved === null ? missing(row) : null
}

const spokenDay = (day: string | null, locale: Locale) => (day ? longDay(day, locale) : '–')

export function useColumns({
  table,
  rows,
  part,
  tools,
}: {
  table: BacklinkTableName
  rows: AnyRow[]
  // A folder or page of the domain. Its lists name neither spam nor other sources.
  part: boolean
  tools: RowTools
}): Column<AnyRow>[] {
  const { t, locale } = usePage()
  const { sourceOf, missing, verdict, clicks } = tools
  const col = <T extends AnyRow>(
    id: string,
    title: string,
    display: (row: T) => ReactNode,
    { numeric = false, mobile = false } = {},
  ): Column<T> => ({
    ...{ id, title, display, numeric, mobile },
    ...((backlinkSorts[table] as readonly string[]).includes(id) && {
      sort: () => 0,
      sortLabel: t('b2SortBy', { column: title }),
    }),
  })
  const count = (value: number | null) => (value === null ? '–' : number(value, locale))
  const day = (value: string | null) => (
    <span className="ln-day" title={value ? longDay(value, locale) : undefined}>
      {spokenDay(value, locale)}
    </span>
  )
  const main = { numeric: true, mobile: true }
  if (table === 'domains') {
    const list = rows as BacklinkDomainRow[]
    return [
      col<BacklinkDomainRow>(
        'domain',
        t('b2Domain'),
        (row) => (
          <Name
            row={row}
            tools={tools}
            star={row.mark?.flag === 'important'}
            lead={<StateMark state={row.state} title={row.unclear ? t('lnUnclear') : undefined} />}
          >
            <DomainSub row={row} missing={missing} />
          </Name>
        ),
        { mobile: true },
      ),
      col<BacklinkDomainRow>(
        'authority',
        t('b2Authority'),
        (row) => sourceOf(row, 'authority', row.authority, <Strength value={row.authority} />),
        main,
      ),
      col<BacklinkDomainRow>(
        'links',
        t('b2Links'),
        (row) => (
          <span className="ln-two">
            {sourceOf(row, 'links', row.links, <b className="bl2-num">{count(row.links)}</b>)}
            {!!row.broken && (
              <small className="ln-bad">{t('lnNoTarget', { count: count(row.broken) })}</small>
            )}
          </span>
        ),
        main,
      ),
      col<BacklinkDomainRow>('mix', t('lnKind'), (row) => (
        <Mix links={row.links} nofollow={row.nofollow} />
      )),
      ...(part
        ? []
        : [
            col<BacklinkDomainRow>('spam', t('lnSpam'), (row) => <Spam value={row.spam} />, {
              numeric: true,
            }),
          ]),
      ...(list.some((row) => row.origins)
        ? [
            col<BacklinkDomainRow>('visits', t('lnVisits'), (row) => count(row.visits ?? null), {
              numeric: true,
            }),
          ]
        : []),
      col<BacklinkDomainRow>('first', t('b2FirstSeen'), (row) => day(row.first), { numeric: true }),
      ...(list.some((row) => row.origins)
        ? [
            col<BacklinkDomainRow>('origins', t('lnKnownFrom'), (row) => (
              <OriginMarks origins={row.origins ?? []} />
            )),
          ]
        : []),
    ] as Column<AnyRow>[]
  }
  if (table === 'links')
    return [
      col<BacklinkLinkRow>(
        'from',
        t('lnFrom'),
        (row) => (
          <Name row={row} tools={tools} lead={<StateMark state={row.state} />}>
            {row.fromCut ? (
              <CutAddress host={shortUrl(row.from)} />
            ) : (
              <span className="ln-clip">{shortUrl(row.from)}</span>
            )}
          </Name>
        ),
        { mobile: true },
      ),
      col<BacklinkLinkRow>('anchor', t('lnAnchor'), (row) => (
        <span className="ln-clip">
          {row.anchor ?? (
            <span className="sub">{t(row.type === 'image' ? 'b2ImageNoText' : 'b2NoText')}</span>
          )}
        </span>
      )),
      col<BacklinkLinkRow>('to', t('lnTo'), (row) => <Goal row={row} />),
      col<BacklinkLinkRow>(
        'authority',
        t('b2Authority'),
        (row) => sourceOf(row, 'authority', row.authority, <Strength value={row.authority} />),
        main,
      ),
      col<BacklinkLinkRow>('mix', t('lnKind'), (row) => (
        <span className="ln-two">
          <span>{kindText(row, t)}</span>
          <small className="sub">{placeText(row, t)}</small>
        </span>
      )),
      col<BacklinkLinkRow>('first', t('b2FirstSeen'), (row) => day(row.first), { numeric: true }),
      col<BacklinkLinkRow>('check', t('lnCheck'), verdict),
    ] as Column<AnyRow>[]
  if (table === 'anchors') {
    const most = Math.max(...(rows as BacklinkAnchorRow[]).map(({ links }) => links), 1)
    return [
      col<BacklinkAnchorRow>('anchor', t('lnAnchor'), (row) => <Name row={row} tools={tools} />, {
        mobile: true,
      }),
      col<BacklinkAnchorRow>('kind', t('b2AnchorKind'), (row) => t(anchorLabels[row.kind])),
      col<BacklinkAnchorRow>(
        'links',
        t('b2Links'),
        (row) =>
          sourceOf(
            row,
            'links',
            row.links,
            <Part value={row.links} most={most}>
              {count(row.links)}
            </Part>,
          ),
        main,
      ),
      col<BacklinkAnchorRow>('domains', t('b2DomainsShort'), (row) => count(row.domains), main),
      col<BacklinkAnchorRow>('nofollow', t('b2Nofollow'), (row) => count(row.nofollow), {
        numeric: true,
      }),
      ...((rows as BacklinkAnchorRow[]).some((row) => row.authority != null)
        ? [
            col<BacklinkAnchorRow>(
              'authority',
              t('b2Authority'),
              (row) => <Strength value={row.authority ?? null} />,
              { numeric: true },
            ),
          ]
        : []),
      col<BacklinkAnchorRow>('first', t('b2FirstSeen'), (row) => day(row.first), { numeric: true }),
    ] as Column<AnyRow>[]
  }
  const most = Math.max(...(rows as BacklinkPageRow[]).map(({ links }) => links), 1)
  const found = (rows as BacklinkPageRow[]).some((row) => clicks(row.url))
  return [
    col<BacklinkPageRow>('url', t('b2TargetPage'), (row) => <Name row={row} tools={tools} />, {
      mobile: true,
    }),
    col<BacklinkPageRow>(
      'links',
      t('b2Links'),
      (row) => (
        <Part value={row.links} most={most}>
          {count(row.links)}
        </Part>
      ),
      main,
    ),
    col<BacklinkPageRow>('domains', t('b2DomainsShort'), (row) => count(row.domains), main),
    ...((rows as BacklinkPageRow[]).some((row) => row.authority != null)
      ? [
          col<BacklinkPageRow>(
            'authority',
            t('b2Authority'),
            (row) => <Strength value={row.authority ?? null} />,
            { numeric: true },
          ),
        ]
      : []),
    ...(found
      ? [
          col<BacklinkPageRow>(
            'clicks',
            t('lnClicks'),
            (row) => count(clicks(row.url)?.clicks ?? null),
            { numeric: true },
          ),
        ]
      : []),
    col<BacklinkPageRow>('status', t('lnPageState'), (row) => <PageState status={row.status} />),
  ] as Column<AnyRow>[]
}

function PageState({ status }: { status: number | null }) {
  const { t } = usePage()
  if (status === null) return <span className="bl2-nil">–</span>
  if (status >= 400) return <b className="ln-bad">{t('lnPageBroken', { status })}</b>
  if (status >= 300) return <b className="ln-warn">{t('lnPageMoved')}</b>
  return <span>{t('lnPageFine')}</span>
}

// While a row is open the list keeps its name and main figures. A single link is known by its page.
const kept: Record<BacklinkTableName, string[]> = {
  domains: ['domain', 'authority', 'links'],
  links: ['from', 'authority'],
  anchors: ['anchor', 'links', 'domains'],
  pages: ['url', 'links', 'domains'],
}
export const listColumns = (table: BacklinkTableName, columns: Column<AnyRow>[]) =>
  columns.filter(({ id }) => kept[table].includes(id))

export const sinceText = (day: string | null, t: Translate, locale: Locale) =>
  day &&
  t('lnSince', {
    date:
      day.slice(0, 4) === new Date().toISOString().slice(0, 4)
        ? shortDay(day, locale)
        : longDay(day, locale),
  })
