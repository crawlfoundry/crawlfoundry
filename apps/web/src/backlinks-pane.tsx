import { useState, type ReactNode } from 'react'
import {
  type BacklinkDomainRow,
  type BacklinkGroups,
  type BacklinkLinkRow,
  type BacklinkPageRow,
  type BacklinkTableName,
  type LinkKind,
  type LinkPlace,
} from '@crawlfoundry/contracts/backlinks'
import { Button, Icon, Loading, Share, Tap } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { OriginMarks } from './backlinks-charts.tsx'
import {
  useReferrerPrices,
  VerdictCell,
  type LinkActions,
  type PageTask,
  type ReferrerCosts,
} from './backlinks-actions.tsx'
import { BackToList } from './backlinks-duo.tsx'
import type { ReferrerFetch } from './backlinks-fetch.tsx'
import {
  anchorLabels,
  Goal,
  kindTints,
  kindLabels,
  kindText,
  linkId,
  pathOf,
  placeLabels,
  placeText,
  Quote,
  rowName,
  shortUrl,
  sinceText,
  Spam,
  StateMark,
  Strength,
  type AnyRow,
} from './backlinks-rows.tsx'
import {
  longDay,
  number,
  useBacklinks,
  type BacklinkTarget,
  type SearchPage,
} from './backlinks-state.ts'
import { CutAddress } from './cut-address.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { euro } from './order-money.tsx'

// Everything known about one row, beside the list (docs/backlinks.md). On a phone it is a step of
// its own with a way back.

type PaneTools = {
  actions: LinkActions
  fetch: ReferrerFetch
  canBuy: boolean
  // The rows of the list are read again.
  refresh: () => void
  close: () => void
  openRow: (table: BacklinkTableName, id: string) => void
}
type Narrow = { kind?: LinkKind; place?: LinkPlace; to?: string; anchor?: string | null }
const batch = 100
// A longer list scrolls past its opened row, which stays in view and as high as these rows.
export const paneRows = 10
// Heights of the parts of a pane, so its cards fill the list beside it.
const height = { head: 67, tiles: 129, foot: 57, card: 90 }

const isDomain = (row: AnyRow): row is BacklinkDomainRow => 'domain' in row
const isLink = (row: AnyRow): row is BacklinkLinkRow => 'from' in row
const isPage = (row: AnyRow): row is BacklinkPageRow => 'url' in row

// ---------------------------------------------------------------- tiles

const shades = ['d1', 'd2', 'd5']

function SplitTile<T extends string>({
  title,
  parts,
  chosen,
  pick,
}: {
  title: string
  parts: { id: T; label: string; links: number; tint?: string }[]
  chosen: T | undefined
  pick: (id: T | undefined) => void
}) {
  const { t, locale } = usePage()
  const list = parts.toSorted((a, b) => b.links - a.links)
  const paint = (i: number) => 'ln-t-' + (list[i]?.tint ?? shades[i] ?? 'none')
  return (
    <div className="ln-tile">
      <b>{title}</b>
      <span className="ln-stack" aria-hidden="true">
        {list.map((part, i) => (
          <Share key={part.id} size="grow" value={part.links} className={paint(i)} />
        ))}
      </span>
      <span className="ln-tile-list">
        {list.slice(0, 3).map((part, i) => (
          <Tap
            key={part.id}
            on={chosen === part.id}
            title={t('lnOnlyThese', { name: part.label })}
            onClick={() => pick(chosen === part.id ? undefined : part.id)}
          >
            <i className={paint(i)} />
            <span className="ln-clip">{part.label}</span>
            <b>{number(part.links, locale)}</b>
          </Tap>
        ))}
      </span>
    </div>
  )
}

function Tiles({
  groups,
  page,
  narrow,
  change,
}: {
  groups: BacklinkGroups
  // Links to one page differ in their texts, all others in their targets.
  page: boolean
  narrow: Narrow
  change: (next: Narrow) => void
}) {
  const { t } = usePage()
  const entries = <K extends string>(counts: Partial<Record<K, number>>) =>
    (Object.entries(counts) as [K, number][]).filter(([, links]) => links > 0)
  const none = t('b2NoText')
  return (
    <div className="ln-tiles">
      <SplitTile
        title={t('lnKind')}
        parts={entries(groups.kinds).map(([id, links]) => ({
          ...{ id, links, label: t(kindLabels[id]), tint: kindTints[id] },
        }))}
        chosen={narrow.kind}
        pick={(kind) => change(kind ? { kind } : {})}
      />
      <SplitTile
        title={t('lnPlace')}
        parts={entries(groups.places).map(([id, links]) => ({
          ...{ id, links, label: t(placeLabels[id]) },
        }))}
        chosen={narrow.place}
        pick={(place) => change(place ? { place } : {})}
      />
      {page ? (
        <SplitTile
          title={t('lnAnchors')}
          parts={(groups.anchors ?? []).map(({ anchor, links }) => ({
            ...{ id: anchor ?? '', label: anchor ?? none, links },
          }))}
          chosen={narrow.anchor === undefined ? undefined : (narrow.anchor ?? '')}
          pick={(anchor) => change(anchor === undefined ? {} : { anchor: anchor || null })}
        />
      ) : (
        <SplitTile
          title={t('lnTargets')}
          parts={(groups.targets ?? []).map(({ to, links }) => ({
            ...{ id: to, label: pathOf(to), links },
          }))}
          chosen={narrow.to}
          pick={(to) => change(to === undefined ? {} : { to })}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------- one link

function LinkFacts({ row }: { row: BacklinkLinkRow }) {
  const { t, locale } = usePage()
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

function LinkCard({
  row,
  tools,
  named,
  rich,
}: {
  row: BacklinkLinkRow
  tools: PaneTools
  // The domain is not in the head, so the card names it.
  named: boolean
  rich: boolean
}) {
  const { t, locale } = usePage()
  const { actions } = tools
  const { may, verdicts, verify, checking } = actions
  const domain = shortUrl(row.from).split('/')[0]
  return (
    <li>
      <span className="ln-card-top">
        <StateMark state={row.state} />
        {row.fromCut ? (
          <b className="ln-clip">{row.title ?? shortUrl(row.from)}</b>
        ) : (
          <a
            className="ln-clip"
            href={row.from}
            target="_blank"
            rel="noreferrer noopener"
            title={shortUrl(row.from)}
          >
            {row.title ?? shortUrl(row.from)}
          </a>
        )}
        <span className="ln-card-check">
          <VerdictCell
            verdict={verdicts.get(linkId(row))}
            pending={checking}
            check={may && row.state !== 'lost' && !row.fromCut ? () => verify([row]) : undefined}
          />
        </span>
      </span>
      <Quote row={row} />
      <small className="sub ln-card-line">
        {named && <b className="ln-clip">{domain}</b>}
        <span>
          {[kindText(row, t), placeText(row, t), sinceText(row.first, t, locale)]
            .filter(Boolean)
            .join(', ')}
        </span>
        <Icon name="right" />
        <Goal row={row} />
      </small>
      {rich && <LinkFacts row={row} />}
    </li>
  )
}

function OneLink({
  row,
  target,
  tools,
}: {
  row: BacklinkLinkRow
  target: BacklinkTarget
  tools: PaneTools
}) {
  const { t } = usePage()
  const api = useBacklinks()
  const domain = shortUrl(row.from).split('/')[0] ?? ''
  const request = {
    domain: target.domain,
    span: target.span,
    table: 'links',
    referrer: domain,
    size: 10,
    ...(target.at && { at: target.at }),
    ...(target.part && { target: target.part }),
  } as const
  const more = useSiteQuery(['backlinks-more', request], (signal) => api.table(request, signal))
  const others = (more.data?.table === 'links' ? more.data.rows : [])
    .filter((other) => linkId(other) !== linkId(row))
    .slice(0, 3)
  return (
    <>
      <div className="ln-one">
        <Quote row={row} big />
        <div className="ln-way">
          <span>
            <small className="sub">{t('lnFrom')}</small>
            {row.fromCut ? <CutAddress host={shortUrl(row.from)} /> : <b>{shortUrl(row.from)}</b>}
          </span>
          <Icon name="right" />
          <span>
            <small className="sub">{t('lnTo')}</small>
            <b>
              <Goal row={row} />
            </b>
          </span>
        </div>
        <LinkFacts row={row} />
      </div>
      {others.length > 0 && (
        <>
          <h3 className="ln-more">
            <Button variant="link" onClick={() => tools.openRow('domains', domain)}>
              {t('lnMoreFrom', { domain })}
            </Button>
          </h3>
          <ul className="ln-cards">
            {others.map((other) => (
              <LinkCard key={linkId(other)} row={other} tools={tools} named={false} rich={false} />
            ))}
          </ul>
        </>
      )}
    </>
  )
}

// ---------------------------------------------------------------- without links

export function FetchLinks({
  domain,
  costs,
  fetch,
  label,
  variant = 'plain',
}: {
  domain: string
  costs: ReferrerCosts
  fetch: ReferrerFetch
  label: 'lnGetLinks' | 'lnGetRest'
  variant?: 'plain' | 'link' | 'primary'
}) {
  const { t, locale } = usePage()
  const cost = costs.of(domain)
  if (!cost || !costs.canBuy) return null
  // The prices read before the purchase do not know the order yet.
  const ordered =
    fetch.bought?.domain === domain &&
    cost.failure?.at === fetch.bought.failedAt &&
    (cost.state === 'never' || cost.state === 'stale')
  const busy = cost.running || fetch.pending === domain || ordered
  if (!busy && !cost.maximumCents) return null
  return (
    <Button
      variant={variant}
      icon={busy ? 'loading' : variant === 'link' ? undefined : 'refresh'}
      disabled={busy || !!fetch.pending}
      onClick={() => fetch.start(domain, cost.maximumCents ?? 0, cost.failure?.at)}
    >
      {busy ? t('lnGetting') : t(label, { price: euro(cost.maximumCents ?? 0, locale) })}
    </Button>
  )
}

const storedText = (
  { links, reported }: Stored,
  t: ReturnType<typeof usePage>['t'],
  locale: ReturnType<typeof usePage>['locale'],
) =>
  reported !== null && reported > links
    ? t('lnStoredOf', { stored: number(links, locale), total: number(reported, locale) })
    : t('lnStoredFew')

function Unsaved({
  row,
  costs,
  tools,
  stored,
}: {
  row: BacklinkDomainRow
  costs: ReferrerCosts
  tools: PaneTools
  stored: Stored
}) {
  const { t, locale } = usePage()
  const { origins, links, visits } = row
  const other = origins && !origins.includes('links')
  const cost = costs.of(row.domain)
  const none = cost?.state === 'fresh' && !cost.running
  const [title, text] = other
    ? [
        t('lnPlaceOpen'),
        [
          origins.includes('search') && links !== null && t('lnGoogleCounts', { count: links }),
          visits !== undefined && t('lnVisitsCame', { count: visits }),
          t('lnSupplierUnknown'),
        ]
          .filter(Boolean)
          .join(' '),
      ]
    : none
      ? [t('lnNoneFound'), t('lnNoneFoundText')]
      : cost?.failure
        ? [t('lnLinksFailed'), t('lnSupplierSilent')]
        : [t('lnNotYet', { count: links ?? 0 }), storedText(stored, t, locale)]
  return (
    <div className="ln-void">
      <div className="ln-ghost" aria-hidden="true" inert>
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i}>
            <i />
            <i />
            <i />
          </span>
        ))}
      </div>
      <div className="ln-void-text" role="status">
        <b>{title}</b>
        <span className="sub">{text}</span>
        {other || none ? (
          <a
            className="btn plain"
            href={'https://' + row.domain}
            target="_blank"
            rel="noreferrer noopener"
          >
            <Icon name="external" />
            {t('lnOpenSite')}
          </a>
        ) : (
          <FetchLinks
            domain={row.domain}
            costs={costs}
            fetch={tools.fetch}
            label="lnGetLinks"
            variant="primary"
          />
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- the pane

function FactLine({ row, clicks }: { row: AnyRow; clicks: SearchPage | undefined }) {
  const { t, locale } = usePage()
  const parts: ReactNode[] = isDomain(row)
    ? [
        row.spam !== null && (
          <span key="spam" title={t('lnSpamHint')}>
            {t('lnSpam')} <Spam value={row.spam} />
          </span>
        ),
        row.visits !== undefined && t('lnVisitCount', { count: row.visits }),
        row.state === 'lost'
          ? t('lnGoneNow')
          : row.first && t('lnSince', { date: longDay(row.first, locale) }),
      ]
    : isLink(row)
      ? [shortUrl(row.from).split('/')[0]]
      : isPage(row)
        ? [
            row.status !== null && row.status >= 400 && (
              <span key="state" className="ln-bad">
                {t('lnPageBroken', { status: row.status })}
              </span>
            ),
            clicks && t('lnClickCount', { count: clicks.clicks }),
            t('lnLinkCount', { count: row.links }),
          ]
        : [
            t(anchorLabels[row.kind]),
            t('lnLinkCount', { count: row.links }),
            row.domains !== null && t('lnDomainCount', { count: row.domains }),
          ]
  return (
    <small className="sub ln-line">
      {parts.filter(Boolean).map((part, i) => (
        <span key={i}>{part}</span>
      ))}
    </small>
  )
}

// The links of the opened row: five batches at a time, and as many cards as fit beside the list.
function usePaneLinks(row: AnyRow, target: BacklinkTarget, rows: number) {
  const api = useBacklinks()
  const [narrow, setNarrow] = useState<Narrow>({})
  const [page, setPage] = useState(1)
  const link = isLink(row)
  const base = {
    domain: target.domain,
    span: target.span,
    table: 'links' as const,
    ...(target.at && { at: target.at }),
    ...(target.part && { target: target.part }),
    ...(isDomain(row) && { referrer: row.domain }),
    ...(isPage(row) && { to: row.url }),
    ...(!isLink(row) && 'anchor' in row && { anchor: row.anchor }),
  }
  const all = useSiteQuery(
    ['backlinks-of', base, { page: 1 }],
    (signal) => api.table({ ...base, size: batch, page: 1 }, signal),
    !link,
  )
  const whole = all.data?.table === 'links' ? all.data : undefined
  const many = (whole?.total ?? 0) > 5
  const room =
    45 +
    Math.min(Math.max(rows, 7), paneRows) * 55 +
    54 -
    height.head -
    height.foot -
    (many ? height.tiles : 0)
  const each = Math.max(3, Math.floor(room / height.card))
  const perBatch = Math.ceil(batch / each)
  const part = Math.floor((page - 1) / perBatch) + 1
  const plain = !Object.keys(narrow).length && part === 1
  const narrowed = useSiteQuery(
    ['backlinks-of', base, { ...narrow, page: part }],
    (signal) => api.table({ ...base, ...narrow, size: batch, page: part }, signal),
    !link && !plain,
  )
  const shown = plain ? all : narrowed
  const data = shown.data?.table === 'links' ? shown.data : undefined
  const total = data?.total ?? 0
  const offset = ((page - 1) % perBatch) * each
  return {
    ...{ all, whole, many, each, narrow, page, setPage, total, data, shown },
    last: Math.max(1, Math.floor(total / batch) * perBatch + Math.ceil((total % batch) / each)),
    cards: data?.rows.slice(offset, offset + each) ?? [],
    from: (part - 1) * batch + offset,
    rich: !!whole && whole.total > 0 && whole.total < 4,
    change: (next: Narrow) => {
      setNarrow(next)
      setPage(1)
    },
  }
}
type PaneLinks = ReturnType<typeof usePaneLinks>
// How many single links of the website are saved and how many the supplier counts.
type Stored = { links: number; reported: number | null }

export function Pane({
  table,
  row,
  target,
  tools,
  rows,
  clicks,
  stored,
}: {
  table: BacklinkTableName
  row: AnyRow
  target: BacklinkTarget
  tools: PaneTools
  // How many rows stand in the list beside it.
  rows: number
  clicks: SearchPage | undefined
  stored: Stored
}) {
  const { t } = usePage()
  const { actions } = tools
  const links = usePaneLinks(row, target, rows)
  const { all, whole } = links
  const missing = whole?.referrer?.missing ?? 0
  const few = isDomain(row) && !!whole && (whole.total === 0 || missing > 0)
  const costs = useReferrerPrices(target, few ? [row.domain] : [], tools.canBuy, () => {
    all.refetch().catch(() => undefined)
    tools.refresh()
  })
  const pageTask =
    actions.tasks && isPage(row) && (isBroken(row) || !row.links) ? pageTaskOf(row, clicks) : undefined
  return (
    <section className="ln-side" id="ln-side" aria-label={rowName(row, t)}>
      <PaneHead {...{ table, row, tools, clicks, pageTask }} known={whole?.rows ?? []} />
      {isLink(row) ? (
        <OneLink row={row} target={target} tools={tools} />
      ) : all.isError ? (
        <LoadProblem query={all} />
      ) : !whole ? (
        <Loading label={t('loading')} />
      ) : whole.total ? (
        <LinkList {...{ row, links, costs, tools }} />
      ) : isDomain(row) ? (
        <Unsaved {...{ row, costs, tools, stored }} />
      ) : (
        <NoLinks {...{ row, clicks, pageTask, actions, stored }} />
      )}
    </section>
  )
}

const isBroken = (row: BacklinkPageRow) => row.status !== null && row.status >= 400
const pageTaskOf = (row: BacklinkPageRow, clicks: SearchPage | undefined): PageTask => ({
  url: row.url,
  kind: isBroken(row) ? 'redirect' : 'links',
  links: row.links,
  status: row.status,
  clicks: clicks?.clicks ?? null,
  position: clicks?.position ?? null,
})

function PaneHead({
  table,
  row,
  tools,
  clicks,
  pageTask,
  known,
}: {
  table: BacklinkTableName
  row: AnyRow
  tools: PaneTools
  clicks: SearchPage | undefined
  pageTask: PageTask | undefined
  // Its links that are read already, to check them at once.
  known: BacklinkLinkRow[]
}) {
  const { t } = usePage()
  const { actions } = tools
  const name = rowName(row, t)
  const icon = (
    id: 'checked' | 'list' | 'star' | 'link',
    label: string,
    run: () => void,
    pressed?: boolean,
  ) => (
    <Button
      variant="ghost"
      icon={id}
      className={'icon-only' + (pressed ? ' ln-star-on' : '')}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={run}
    />
  )
  const checkable = (isLink(row) ? [row] : known).filter(
    ({ state, fromCut }) => state !== 'lost' && !fromCut,
  )
  return (
    <header className="ln-side-head">
      <BackToList close={tools.close} />
      <div className="ln-side-name">
        <h2>
          {'state' in row && <StateMark state={row.state} />}
          <span className="ln-clip" title={name}>
            {name}
          </span>
          {isDomain(row) && row.origins && <OriginMarks origins={row.origins} />}
        </h2>
        <FactLine row={row} clicks={clicks} />
      </div>
      <div className="ln-side-acts">
        {actions.may &&
          checkable.length > 0 &&
          icon('checked', t('lnCheckAll', { count: checkable.length }), () => actions.verify(checkable))}
        {isDomain(row) && (
          <>
            {actions.tasks &&
              row.state === 'lost' &&
              icon('list', t('lnTask'), () => actions.task([row.domain], 'lost'))}
            {actions.marks && star(row, t, actions, icon)}
          </>
        )}
        {pageTask?.kind === 'redirect' &&
          icon('list', t('lnTaskRedirect'), () => actions.pageTasks([pageTask]))}
        {isLink(row) &&
          table === 'links' &&
          icon('link', t('lnAllOfDomain'), () =>
            tools.openRow('domains', shortUrl(row.from).split('/')[0] ?? ''),
          )}
        <Outside row={row} />
        <Button
          variant="ghost"
          icon="close"
          className="icon-only ln-shut"
          title={t('close')}
          aria-label={t('close')}
          onClick={tools.close}
        />
      </div>
    </header>
  )
}
const star = (
  row: BacklinkDomainRow,
  t: ReturnType<typeof usePage>['t'],
  actions: LinkActions,
  icon: (id: 'star', label: string, run: () => void, pressed: boolean) => ReactNode,
) => {
  const important = row.mark?.flag === 'important'
  return icon(
    'star',
    t(important ? 'lnForget' : 'lnRemember'),
    () => actions.mark([row.domain], important ? null : 'important'),
    important,
  )
}

// An address without its path would lead to another page.
function Outside({ row }: { row: AnyRow }) {
  const { t } = usePage()
  const address = isLink(row)
    ? !row.fromCut && row.from
    : isDomain(row)
      ? 'https://' + row.domain
      : isPage(row) && row.url
  if (!address) return null
  const label = t(isDomain(row) ? 'lnOpenSite' : 'lnOpenPage')
  return (
    <a
      className="btn ghost icon-only"
      href={address}
      target="_blank"
      rel="noreferrer noopener"
      title={label}
      aria-label={label}
    >
      <Icon name="external" />
    </a>
  )
}

// A page or link text without a saved link.
function NoLinks({
  row,
  clicks,
  pageTask,
  actions,
  stored,
}: {
  row: AnyRow
  clicks: SearchPage | undefined
  pageTask: PageTask | undefined
  actions: LinkActions
  stored: Stored
}) {
  const { t, locale } = usePage()
  const bare = isPage(row) && !row.links
  const text = bare
    ? clicks
      ? t('lnNoBacklinkClicks', {
          count: clicks.clicks,
          position: (clicks.position ?? 0).toLocaleString(locale, { maximumFractionDigits: 1 }),
        })
      : t('lnNoBacklinkText')
    : storedText(stored, t, locale)
  return (
    <div className="ln-void">
      <div className="ln-void-text" role="status">
        <b>{t(bare ? 'lnNoBacklink' : 'lnNoneSaved')}</b>
        <span className="sub">{text}</span>
        {bare && pageTask && (
          <Button
            variant="primary"
            icon="list"
            disabled={actions.tasking}
            onClick={() => actions.pageTasks([pageTask])}
          >
            {t('lnTask')}
          </Button>
        )}
      </div>
    </div>
  )
}

function LinkList({
  row,
  links,
  costs,
  tools,
}: {
  row: AnyRow
  links: PaneLinks
  costs: ReferrerCosts
  tools: PaneTools
}) {
  const { t, locale } = usePage()
  const { whole, many, each, narrow, change, cards, data, shown, total, from, last, page, setPage } =
    links
  const cover = whole?.referrer
  const turn = (icon: 'left' | 'right', label: string, next: number) => (
    <Button
      variant="ghost"
      icon={icon}
      className="icon-only"
      aria-label={label}
      disabled={next < 1 || next > last}
      onClick={() => setPage(next)}
    />
  )
  return (
    <>
      {many && whole?.groups && (
        <Tiles groups={whole.groups} page={isPage(row)} narrow={narrow} change={change} />
      )}
      {shown.isError ? (
        <LoadProblem query={shown} />
      ) : (
        <ul className={'ln-cards' + (links.rich ? ' rich' : '')} aria-busy={!data || undefined}>
          {cards.map((card, i) => (
            <LinkCard
              key={linkId(card) + String(i)}
              row={card}
              tools={tools}
              named={!isDomain(row)}
              rich={links.rich}
            />
          ))}
        </ul>
      )}
      <footer className="ln-side-foot">
        <span className="sub">
          {total > each
            ? t('lnRange', {
                from: number(from + 1, locale),
                to: number(from + cards.length, locale),
                total: number(total, locale),
              })
            : t('lnLinkCount', { count: total })}
        </span>
        {isDomain(row) && !!cover?.missing && cover.reported !== null && (
          <span className="ln-rest">
            <span className="sub">{t('lnInAll', { count: number(cover.reported, locale) })}</span>
            <FetchLinks
              domain={row.domain}
              costs={costs}
              fetch={tools.fetch}
              label="lnGetRest"
              variant="link"
            />
          </span>
        )}
        {last > 1 && (
          <span className="ln-turn">
            {turn('left', t('lnPrevious'), page - 1)}
            <span>
              {number(page, locale)} / {number(last, locale)}
            </span>
            {turn('right', t('lnNext'), page + 1)}
          </span>
        )}
      </footer>
    </>
  )
}
