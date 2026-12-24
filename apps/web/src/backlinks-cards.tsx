import { useMemo, useState, type ReactNode } from 'react'
import type { BacklinkPrices, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { Button, Check, Icon, Loading, Share, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { Card, Mark } from './backlinks-charts.tsx'
import {
  authorityTone,
  longDay,
  number,
  pageKey,
  percent,
  spamTone,
  type SearchPage,
} from './backlinks-state.ts'
import { moduleName, sourceNames, type Fetch } from './backlinks-purchase.tsx'

// Saved lists that may not be shown right now. Buying one again is a choice, never an accident.
export function WithheldNote({ prices }: { prices: BacklinkPrices | undefined }) {
  const { t } = usePage()
  if (!prices?.withheld.length) return null
  const names = prices.withheld.map((module) => moduleName(module, t)).join(', ')
  return <p className="sub">{t('b2WithheldParts', { names })}</p>
}

export function SourcesCard({
  fetch,
  view,
  prices,
  history,
  other,
}: {
  fetch: Fetch
  view: BacklinkView | undefined
  prices: {
    isError: boolean
    error: unknown
    refetch: () => Promise<unknown>
    data?: BacklinkPrices | undefined
  }
  history: () => void
  other: () => void
}) {
  const { t, locale } = usePage()
  const stand = view && Object.values(view.modules).toSorted().at(-1)
  const paid = fetch.sources.filter((s) => s.maximumCents > 0).length
  return (
    <Card
      title={t('b2Sources')}
      note={
        fetch.sources.length
          ? t('b2SourcesNote', { count: fetch.chosen.length, total: fetch.sources.length, paid })
          : undefined
      }
      className="bl2-sources"
      foot={
        <div className="bl2-source-actions">
          <Button icon="globe" onClick={other}>
            {t('b2OtherDomain')}
          </Button>
          <Button icon="history" disabled={!view?.states.length} onClick={history}>
            {t('b2History', { count: view?.states.length ?? 0 })}
          </Button>
        </div>
      }
    >
      {prices.isError ? (
        <LoadProblem query={prices} />
      ) : !prices.data ? (
        <Loading label={t('loading')} />
      ) : !fetch.sources.length ? (
        <p className="sub">{fetch.reason ?? t('b2NoOffer')}</p>
      ) : (
        <>
          <ul className="bl2-source-list">
            {fetch.sources.map((source) => {
              const [name, hint] = sourceNames[source.id]
              const date =
                view &&
                source.parts
                  .filter((p) => p.domain === view.domain)
                  .map((p) => view.modules[p.module])
                  .filter(Boolean)
                  .toSorted()
                  .at(-1)
              return (
                <li key={source.id} className={fetch.off.includes(source.id) ? 'off' : undefined}>
                  <Check
                    label={t(name)}
                    checked={!fetch.off.includes(source.id)}
                    disabled={fetch.waiting}
                    change={(on) => fetch.toggle(source.id, on)}
                  />
                  <span className="sub bl2-source-hint">
                    {source.rows !== null
                      ? t('b2SrcRows', { count: number(source.rows, locale) })
                      : t(hint, { count: source.parts.length })}
                    {date && ' · ' + t('b2StandShort', { date: longDay(date, locale) })}
                  </span>
                  <b className="bl2-num">{euro(source.maximumCents, locale)}</b>
                </li>
              )
            })}
          </ul>
          <WithheldNote prices={prices.data} />
          <div className="bl2-source-sum">
            <span className="sub">
              {stand
                ? t('b2Stand', { date: longDay(stand, locale) })
                : !prices.data.withheld.length && t('b2NoStand')}
            </span>
            <strong>
              {t('b2Sum')} {euro(fetch.total, locale)}
            </strong>
          </div>
        </>
      )}
      {!fetch.review && fetch.origin === 'page' && fetch.problem}
    </Card>
  )
}

// ---------------------------------------------------------------- next steps

export type Step = {
  id: string
  mark: 'lost' | 'warn' | 'spam' | 'new' | 'active'
  title: string
  detail: string
  count: number
  // Shown instead of the count, such as the price of missing parts.
  value?: string
  go: () => void
}
export function NextSteps({ steps }: { steps: Step[] }) {
  const { t, locale } = usePage()
  return (
    <Card title={t('b2NextSteps')} className="bl2-steps">
      {steps.length ? (
        <ul className="bl2-step-list">
          {steps.map((step) => (
            <li key={step.id}>
              <Button variant="ghost" onClick={step.go}>
                <span className={'bl2-step-icon ' + step.mark}>
                  <Mark kind={step.mark === 'warn' ? 'spam' : step.mark} />
                </span>
                <span className="bl2-step-text">
                  <strong>{step.title}</strong>
                  {step.detail && <span className="sub">{step.detail}</span>}
                </span>
                <b className="bl2-num">{step.value ?? number(step.count, locale)}</b>
                <Icon name="next" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sub">{t('b2NoSteps')}</p>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------- cards

export function TargetPages({
  view,
  pages,
  more,
}: {
  view: BacklinkView
  pages: Map<string, SearchPage> | undefined | 'loading'
  more: ReactNode
}) {
  const { t, locale } = usePage()
  const search = pages instanceof Map ? pages : undefined
  return (
    <Card
      title={t('b2TargetPages')}
      note={search ? t('b2TargetGsc') : t('b2TargetLinks')}
      className="bl2-targets"
      foot={more}
    >
      <div className="bl2-mini">
        <Table caption={t('b2TargetPages')}>
          <thead>
            <tr>
              <th>{t('b2Page')}</th>
              <th className="num">{t('b2Links')}</th>
              <th className="num">{t('b2DomainsShort')}</th>
              {search && <th className="num">{t('b2Clicks')}</th>}
              {search && <th className="num">{t('b2AvgPosition')}</th>}
            </tr>
          </thead>
          <tbody>
            {view.pages.map((page) => {
              const gsc = search?.get(pageKey(page.url) ?? '')
              return (
                <tr key={page.url}>
                  <td>
                    <code className="bl2-path">{URL.parse(page.url)?.pathname ?? page.url}</code>
                    {page.status !== null && page.status >= 400 && (
                      <span className="bl2-code bad">
                        <Mark kind="lost" /> {page.status}
                      </span>
                    )}
                  </td>
                  <td className="num">
                    <b>{number(page.links, locale)}</b>
                  </td>
                  <td className="num">{page.domains === null ? '–' : number(page.domains, locale)}</td>
                  {search && <td className="num">{gsc ? number(gsc.clicks, locale) : '–'}</td>}
                  {search && (
                    <td className="num">
                      {gsc?.position == null
                        ? '–'
                        : gsc.position.toLocaleString(locale, { maximumFractionDigits: 1 })}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

const anchorKinds = ['brand', 'topic', 'url', 'generic', 'empty'] as const
const kindLabel = {
  brand: 'b2KindBrand',
  topic: 'b2KindTopic',
  url: 'b2KindUrl',
  generic: 'b2KindGeneric',
  empty: 'b2KindEmpty',
} as const
export function AnchorsCard({
  anchors,
  open,
}: {
  anchors: NonNullable<BacklinkView['anchors']>
  open: (filter?: string) => void
}) {
  const { t, locale } = usePage()
  const tone = anchors.risk >= 70 ? 'bad' : anchors.risk >= 40 ? 'warn' : 'good'
  return (
    <Card
      title={t('b2Anchors')}
      note={t('b2AnchorsNote', { count: anchors.distinct })}
      className="bl2-anchors"
    >
      <div className="bl2-stack" role="img" aria-label={t('b2AnchorsShare')}>
        {anchors.groups.map((g) => (
          <Share key={g.kind} size="grow" value={g.links} className={'bl2-kind-bar k-' + g.kind} />
        ))}
      </div>
      <ul className="bl2-share-list">
        {anchorKinds.map((kind) => {
          const links = anchors.groups.find((g) => g.kind === kind)?.links ?? 0
          return (
            <li key={kind}>
              <Button variant="ghost" onClick={() => open(kind)}>
                <span className={'bl2-swatch k-' + kind} aria-hidden="true" />
                <span>{t(kindLabel[kind])}</span>
                <b className="bl2-num">{number(links, locale)}</b>
                <span className="sub bl2-num">{percent(links, anchors.total, locale)}</span>
              </Button>
            </li>
          )
        })}
      </ul>
      {anchors.leaders.length > 0 && (
        <div className="bl2-leaders">
          <strong className="bl2-fact-label">{t('b2TopAnchors')}</strong>
          <ol>
            {anchors.leaders.map((row) => (
              <li key={row.anchor}>
                <span className={'bl2-swatch k-' + row.kind} aria-hidden="true" />
                <span className="bl2-clip">{row.anchor}</span>
                <b className="bl2-num">{number(row.links, locale)}</b>
              </li>
            ))}
          </ol>
        </div>
      )}
      <Button variant="ghost" className={'bl2-risk ' + tone} onClick={() => open('topic')}>
        <span
          className={'bl2-step-icon ' + (tone === 'good' ? 'new' : tone === 'warn' ? 'warn' : 'lost')}
        >
          <Mark kind={tone === 'good' ? 'new' : tone === 'warn' ? 'spam' : 'lost'} />
        </span>
        <span className="bl2-step-text">
          <strong>
            {t('b2AnchorRisk', { value: anchors.risk })} ·{' '}
            {t(tone === 'good' ? 'b2Unremarkable' : tone === 'warn' ? 'b2Watch' : 'b2Suspicious')}
          </strong>
          <span className="sub bl2-clip">
            {anchors.top
              ? t('b2TopTopic', {
                  anchor: anchors.top.anchor,
                  share: percent(anchors.top.links, anchors.total, locale),
                })
              : t('b2NoTopic')}
          </span>
        </span>
      </Button>
    </Card>
  )
}

function Split({
  title,
  rows,
  total,
  names,
}: {
  title: string
  rows: { name: string; count: number }[]
  total: number
  names: (name: string) => string
}) {
  const { locale } = usePage()
  const top = rows[0]
  return (
    <div className="bl2-split">
      <div className="bl2-split-head">
        <strong>{title}</strong>
        {top && (
          <span className="sub">
            {names(top.name)} {percent(top.count, total, locale)}
          </span>
        )}
      </div>
      <div className="bl2-stack">
        {rows.slice(0, 5).map((row, i) => (
          <Share key={row.name} size="grow" value={row.count} className={'bl2-part p' + i} />
        ))}
      </div>
      <div className="bl2-split-legend">
        {rows.slice(0, 5).map((row, i) => (
          <span key={row.name}>
            <span className={'bl2-swatch p' + i} aria-hidden="true" />
            {names(row.name)} <b>{percent(row.count, total, locale)}</b>
          </span>
        ))}
      </div>
    </div>
  )
}
export function FeaturesCard({
  features,
  more,
}: {
  features: NonNullable<BacklinkView['features']>
  more: ReactNode
}) {
  const { t } = usePage()
  const total = (rows: { count: number }[]) => rows.reduce((n, r) => n + r.count, 0)
  const name = (prefix: string) => (value: string) => {
    const key = prefix + value
    const known = [
      'b2Type_text',
      'b2Type_image',
      'b2Type_redirect',
      'b2Type_other',
      'b2Pos_content',
      'b2Pos_sidebar',
      'b2Pos_footer',
      'b2Pos_navigation',
      'b2Pos_header',
      'b2Pos_other',
    ]
    return known.includes(key) ? t(key as 'b2Type_text') : value
  }
  return (
    <Card title={t('b2Features')} className="bl2-features" foot={more}>
      {features.attributes.length > 0 && (
        <Split
          title={t('b2Attribute')}
          rows={features.attributes}
          total={total(features.attributes)}
          names={(v) => v}
        />
      )}
      {features.types.length > 0 && (
        <Split
          title={t('b2LinkType')}
          rows={features.types}
          total={total(features.types)}
          names={name('b2Type_')}
        />
      )}
      {features.locations.length > 0 && (
        <Split
          title={t('b2Position')}
          rows={features.locations}
          total={total(features.locations)}
          names={name('b2Pos_')}
        />
      )}
    </Card>
  )
}

export const signalsReady = ({ signals: s }: BacklinkView) =>
  s.spam !== null ||
  (s.follow !== null && !!s.links) ||
  s.brokenPages !== null ||
  s.brokenLinks !== null ||
  s.redirects !== null ||
  s.ips !== null ||
  (!!s.domains && !!s.links)
export function SignalsCard({ view }: { view: BacklinkView }) {
  const { t, locale } = usePage()
  const s = view.signals
  const tiles: ReactNode[] = []
  if (s.spam !== null)
    tiles.push(
      <div key="spam" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2SpamSignals')}</span>
        <span className="bl2-tile-value">
          <b className={'bl2-num ' + spamTone(s.spam)}>{s.spam}</b>
        </span>
        <span className="sub">
          {s.spamLinks !== null && s.spamDomains !== null
            ? t('b2SpamFrom', {
                links: number(s.spamLinks, locale),
                domains: number(s.spamDomains, locale),
              })
            : t('b2SpamScoreHint')}
        </span>
      </div>,
    )
  if (s.follow !== null && s.links)
    tiles.push(
      <div key="follow" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2FollowShare')}</span>
        <span className="bl2-tile-value">
          <b
            className={
              'bl2-num ' +
              (s.follow / s.links >= 0.6 ? 'good' : s.follow / s.links >= 0.4 ? 'warn' : 'bad')
            }
          >
            {percent(s.follow, s.links, locale)}
          </b>
        </span>
        <span className="sub">{t('b2FollowHint', { count: number(s.follow, locale) })}</span>
      </div>,
    )
  if (s.brokenPages !== null || s.brokenLinks !== null)
    tiles.push(
      <div key="broken" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2BrokenTargets')}</span>
        <span className="bl2-tile-value">
          <b>{number(s.brokenPages ?? 0, locale)}</b>
          {(s.brokenPages ?? 0) > 0 && (
            <span className="bl2-code bad">
              <Mark kind="lost" /> 4xx
            </span>
          )}
        </span>
        <span className="sub">{t('b2BrokenHint', { count: number(s.brokenLinks ?? 0, locale) })}</span>
      </div>,
    )
  if (s.redirects !== null)
    tiles.push(
      <div key="redirects" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2Redirects')}</span>
        <span className="bl2-tile-value">
          <b>{number(s.redirects, locale)}</b>
          {s.links ? <span className="sub">{percent(s.redirects, s.links, locale)}</span> : null}
        </span>
        <span className="sub">{t('b2RedirectsHint')}</span>
      </div>,
    )
  if (s.ips !== null)
    tiles.push(
      <div key="ips" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2Ips')}</span>
        <span className="bl2-tile-value">
          <b
            className={
              s.domains
                ? 'bl2-num ' +
                  (s.ips / s.domains >= 0.7 ? 'good' : s.ips / s.domains >= 0.4 ? 'warn' : 'bad')
                : undefined
            }
          >
            {number(s.ips, locale)}
          </b>
        </span>
        <span className="sub">
          {s.subnets === null ? '' : t('b2NetsShort', { count: number(s.subnets, locale) })}
        </span>
      </div>,
    )
  if (s.domains && s.links)
    tiles.push(
      <div key="density" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2LinksPerDomain')}</span>
        <span className="bl2-tile-value">
          <b
            className={
              'bl2-num ' +
              (s.links / s.domains <= 5 ? 'good' : s.links / s.domains <= 15 ? 'warn' : 'bad')
            }
          >
            {(s.links / s.domains).toLocaleString(locale, { maximumFractionDigits: 1 })}
          </b>
        </span>
        <span className="sub">{t('b2DensityShort')}</span>
      </div>,
    )
  if (!tiles.length) return null
  return (
    <Card title={t('b2Signals')} className="bl2-signals">
      <div className="bl2-tiles">{tiles}</div>
    </Card>
  )
}

export function AuthorityCard({
  authority,
  more,
}: {
  authority: NonNullable<BacklinkView['authority']>
  more: ReactNode
}) {
  const { t, locale } = usePage()
  const [hover, setHover] = useState<number>()
  const peak = Math.max(1, ...authority.buckets)
  const groups = { good: 0, warn: 0, bad: 0 }
  authority.buckets.forEach((count, i) => (groups[authorityTone(i * 10)] += count))
  return (
    <Card
      title={t('b2AuthorityTitle')}
      note={
        <span className={'bl2-num ' + authorityTone(authority.median)}>
          {t('b2Median', { value: authority.median })}
        </span>
      }
      className="bl2-authority-card"
      foot={more}
    >
      <div
        className="bl2-histogram"
        role="img"
        aria-label={t('b2AuthorityAria', { count: authority.domains })}
      >
        {authority.buckets.map((count, i) => (
          <div
            key={i}
            className="bl2-bin"
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(undefined)}
            title={t('b2BinTitle', { from: i * 10, to: i * 10 + 9, count })}
          >
            <span className={'bl2-bin-count' + (hover === i ? ' on' : '')}>{number(count, locale)}</span>
            <Share
              size="height"
              value={Math.max(2, (count / peak) * 100)}
              className={'bl2-bin-bar ' + authorityTone(i * 10)}
            />
            <span className="bl2-axis-label">{i * 10}</span>
          </div>
        ))}
      </div>
      <div className="bl2-legend">
        {(['good', 'warn', 'bad'] as const).map((tone) => (
          <span key={tone}>
            <span className={'bl2-swatch ' + tone} aria-hidden="true" />
            {t(tone === 'good' ? 'b2Strong' : tone === 'warn' ? 'b2Middle' : 'b2Weak')}{' '}
            <b>{number(groups[tone], locale)}</b>
          </span>
        ))}
        <span className="sub">
          {t('b2MedianOf', { value: authority.median, count: number(authority.domains, locale) })}
          {authority.unrated > 0 &&
            ' · ' +
              t('b2Unrated', { count: authority.unrated, value: number(authority.unrated, locale) })}
        </span>
      </div>
    </Card>
  )
}

const platformKeys = {
  b2Platform_blogs: 1,
  b2Platform_news: 1,
  b2Platform_ecommerce: 1,
  b2Platform_cms: 1,
  b2Platform_message_boards: 1,
  b2Platform_organization: 1,
  b2Platform_wikis: 1,
  b2Platform_unknown: 1,
}

export function OriginCard({ origin }: { origin: NonNullable<BacklinkView['origin']> }) {
  const { t, locale } = usePage()
  const regions = useMemo(() => new Intl.DisplayNames(locale, { type: 'region' }), [locale])
  const list = (rows: { name: string; count: number }[], name: (v: string) => string) => {
    const total = origin.links || rows.reduce((n, r) => n + r.count, 0)
    const peak = Math.max(1, ...rows.map((r) => r.count))
    return (
      <ul className="bl2-bars-list">
        {rows.slice(0, 7).map((row) => (
          <li key={row.name}>
            <span className="bl2-clip">{name(row.name)}</span>
            <span className="bl2-hbar">
              <Share value={(row.count / peak) * 100} />
            </span>
            <b className="bl2-num">{percent(row.count, total, locale)}</b>
          </li>
        ))}
      </ul>
    )
  }
  const country = (code: string) => {
    try {
      return /^[A-Z]{2}$/u.test(code) ? (regions.of(code) ?? code) : code
    } catch {
      return code
    }
  }
  const platformName = (name: string) => {
    const key = ('b2Platform_' + name.replaceAll('-', '_')) as 'b2Platform_blogs'
    return key in platformKeys ? t(key) : name
  }
  return (
    <Card
      title={t('b2Origin')}
      note={t('b2OriginNote', { count: number(origin.links, locale) })}
      className="bl2-origin"
    >
      <div className="bl2-origin-grid">
        {origin.tlds.length > 0 && (
          <div>
            <strong className="bl2-fact-label">{t('b2Tlds')}</strong>
            {list(origin.tlds, (v) => '.' + v.replace(/^\./u, ''))}
          </div>
        )}
        {origin.countries.length > 0 && (
          <div>
            <strong className="bl2-fact-label">{t('b2Countries')}</strong>
            {list(origin.countries, country)}
          </div>
        )}
      </div>
      {origin.platforms.length > 0 && (
        <Split
          title={t('b2Platforms')}
          rows={origin.platforms}
          total={origin.links}
          names={platformName}
        />
      )}
    </Card>
  )
}

export function More({ label, go }: { label: string; go: () => void }) {
  return (
    <Button variant="ghost" className="bl2-more" onClick={go}>
      <span>{label}</span>
      <Icon name="next" />
    </Button>
  )
}

// ---------------------------------------------------------------- page

// A silhouette of one card of the situation: shapes only, never numbers.
export function Ghost({ kind }: { kind: 'line' | 'gauge' | 'dots' | 'bars' | 'list' | 'stack' }) {
  const stroke = {
    stroke: 'var(--viz-grid)',
    strokeWidth: 3,
    fill: 'none',
    strokeLinecap: 'round',
  } as const
  const fill = { fill: 'var(--viz-neutral-soft)' }
  return (
    <svg
      className="bl2-ghost"
      viewBox="0 0 120 56"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {kind === 'line' && <path d="M4 44 L28 38 L50 40 L72 26 L94 22 L116 12" {...stroke} />}
      {kind === 'gauge' && <path d="M34 50 A26 26 0 0 1 86 50" {...stroke} strokeWidth={8} />}
      {kind === 'dots' &&
        [
          [14, 40],
          [26, 22],
          [44, 34],
          [58, 14],
          [70, 42],
          [86, 26],
          [100, 36],
          [110, 16],
        ].map(([cx = 0, cy = 0]) => <circle key={cx} cx={cx} cy={cy} r={4} {...fill} />)}
      {kind === 'bars' &&
        [30, 42, 24, 36, 18, 28, 12].map((h, i) => (
          <rect key={i} x={6 + i * 16} y={52 - h} width={11} height={h} rx={2} {...fill} />
        ))}
      {kind === 'list' &&
        [10, 24, 38, 52].map((y, i) => (
          <rect key={y} x={4} y={y - 5} width={110 - i * 18} height={6} rx={3} {...fill} />
        ))}
      {kind === 'stack' && (
        <>
          <rect x={4} y={14} width={112} height={10} rx={5} {...fill} />
          <rect x={4} y={34} width={70} height={6} rx={3} {...fill} />
          <rect x={4} y={46} width={48} height={6} rx={3} {...fill} />
        </>
      )}
    </svg>
  )
}
