import { useState } from 'react'
import { Segments, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { followShare, linkOrigins } from '@crawlfoundry/contracts/link-report'
import { formatDay } from './analytics-labels.ts'
import {
  anchorKinds,
  anchorRows,
  authorityTone,
  linkPageRows,
  linkSummary,
  pageHost,
  pageKey,
  pathOf,
  referrerRows,
  spamTone,
  strength,
  entityRow,
} from '@crawlfoundry/contracts/domain-view'
import { BarList, Columns, Stack, CellBar } from './domain-view-charts.tsx'
import {
  AllLink,
  Card,
  FullList,
  Missing,
  Num,
  SavedNote,
  Table,
  useOpenList,
} from './domain-view-parts.tsx'
import type { Shared } from './domain-view-model.ts'
import { EditCompare } from './domain-view-rivals.tsx'

type AnchorRow = ReturnType<typeof anchorRows>[number]
export function Anchors({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const openList = useOpenList()
  const rows = anchorRows(shared.docs)
  if (!rows.length) return <Missing shared={shared} block="links" title={t('dvAnchors')} span={4} />
  const top = [...rows].sort((a, b) => (b.domains ?? b.links) - (a.domains ?? a.links)).slice(0, 8)
  const label = (r: AnchorRow) =>
    r.anchor ? <bdi>{r.anchor}</bdi> : <span className="sub">{t('dvEmptyAnchor')}</span>
  const columns: Column<AnchorRow>[] = [
    {
      id: 'anchor',
      title: t('dvAnchor'),
      mobile: true,
      sort: (r) => r.anchor ?? '',
      display: (r) => (
        <span className="dv-kw" title={r.anchor ?? ''}>
          {label(r)}
        </span>
      ),
    },
    {
      id: 'domains',
      title: t('dvRefDomains'),
      numeric: true,
      mobile: true,
      sort: (r) => r.domains ?? -1,
      display: (r) => shared.fmt.int(r.domains),
    },
    {
      id: 'links',
      title: t('dvLinks'),
      numeric: true,
      sort: (r) => r.links,
      display: (r) => shared.fmt.int(r.links),
    },
    {
      id: 'follow',
      title: t('dvFollow'),
      numeric: true,
      sort: (r) => followShare(r) ?? -1,
      display: (r) => {
        const share = followShare(r)
        return share === null ? '–' : shared.fmt.pct(share)
      },
    },
    {
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? formatDay(r.first, locale) : '–'),
    },
  ]
  const kinds = anchorKinds(rows, shared.domain)
  return (
    <Card
      title={t('dvAnchors')}
      info={t('dvAnchorsInfo')}
      span={4}
      foot={<AllLink count={rows.length} open={() => openList('anchors')} />}
    >
      <BarList
        rows={top.map((r, i) => ({
          key: (r.anchor ?? '') + i,
          label: label(r),
          value: r.domains ?? r.links,
          text: shared.fmt.int(r.domains ?? r.links),
          color: 'var(--viz-domain-4)',
          title:
            (r.anchor ?? t('dvEmptyAnchor')) +
            ' · ' +
            t('dvAnchorRow', { domains: shared.fmt.int(r.domains), links: shared.fmt.int(r.links) }),
        }))}
      />
      <Columns
        label={t('dvAnchorKinds')}
        height={120}
        format={(v) => shared.fmt.int(v)}
        items={anchorStyle.map(([kind, label, color]) => ({
          label: t(label),
          value: kinds[kind],
          color,
          tip: t('dvLinks'),
        }))}
      />
      <FullList
        shared={shared}
        list="anchors"
        title={t('dvAnchors')}
        server={{
          kind: 'anchor',
          read: (e) => entityRow<AnchorRow>(e),
          sorts: { anchor: 'key', domains: 'domains', links: 'links', first: 'first' },
          state: 'current',
        }}
        columns={columns}
        fallback="-domains"
        identify={(r) => r.anchor ?? ''}
        dialog
      />
    </Card>
  )
}
const anchorStyle = [
  ['brand', 'dvAnchorBrand', 'var(--viz-info)'],
  ['empty', 'dvEmptyAnchor', 'var(--viz-neutral)'],
  ['other', 'dvAnchorOther', 'var(--viz-domain-4)'],
] as const

export function Origin({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = linkSummary(shared.docs)
  const [view, setView] = useState<'countries' | 'tlds'>('countries')
  const list = (view === 'countries' ? s?.countries : s?.tlds) ?? []
  if (!s || (!s.countries?.length && !s.tlds?.length))
    return <Missing shared={shared} block="links" title={t('dvOrigin')} span={4} />
  const total = s.links
  return (
    <Card
      title={t('dvOrigin')}
      info={t('dvOriginInfo')}
      span={4}
      switcher={
        <Segments
          label={t('dvOrigin')}
          value={view}
          change={setView}
          options={[
            { value: 'countries', label: t('dvCountries') },
            { value: 'tlds', label: t('dvTlds') },
          ]}
        />
      }
    >
      <BarList
        slots={8}
        rows={linkOrigins(list, total).map((x) => ({
          key: x.name ?? '',
          label: <bdi>{x.name ?? t('dvRemaining')}</bdi>,
          value: x.count,
          text: shared.fmt.int(x.count),
          sub: total ? shared.fmt.pct((x.count / total) * 100) : '–',
          color: 'var(--viz-domain-1)',
          title: x.name ?? t('dvRemaining'),
        }))}
      />
    </Card>
  )
}

export function Attributes({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = linkSummary(shared.docs)
  const [view, setView] = useState<'attributes' | 'types' | 'locations' | 'platforms'>('attributes')
  if (!s) return <Missing shared={shared} block="links" title={t('dvAttributes')} span={4} />
  const follow = followShare(s)
  const list = s[view] ?? []
  const total = list.reduce((sum, x) => sum + x.count, 0)
  return (
    <Card
      title={t('dvAttributes')}
      info={t('dvAttributesInfo')}
      span={4}
      switcher={
        <Segments
          label={t('dvAttributes')}
          value={view}
          change={setView}
          options={[
            { value: 'attributes', label: t('dvRel') },
            { value: 'types', label: t('dvTypes') },
            { value: 'locations', label: t('dvLocations') },
            { value: 'platforms', label: t('dvPlatforms') },
          ]}
        />
      }
    >
      <div className="dv-lead">
        <Num
          big
          text={follow === null ? '–' : shared.fmt.pct(follow)}
          tone={follow === null ? 'neutral' : follow >= 50 ? 'good' : 'warn'}
        />
        <span className="sub">{t('dvFollowLead')}</span>
      </div>
      <Stack
        label={t('dvFollow')}
        parts={
          s.nofollow === undefined
            ? []
            : [
                {
                  key: 'f',
                  value: s.links - s.nofollow,
                  color: 'var(--viz-good)',
                  title: t('dvFollow') + ': ' + shared.fmt.int(s.links - s.nofollow),
                },
                {
                  key: 'n',
                  value: s.nofollow,
                  color: 'var(--viz-neutral)',
                  title: t('dvNofollow') + ': ' + shared.fmt.int(s.nofollow),
                },
              ]
        }
      />
      {list.length ? (
        <BarList
          slots={6}
          rows={list.slice(0, 6).map((x) => ({
            key: x.name,
            label: <bdi>{x.name}</bdi>,
            value: x.count,
            text: shared.fmt.int(x.count),
            sub: shared.fmt.pct((x.count / (total || 1)) * 100),
            color: 'var(--viz-domain-8)',
            title: x.name,
          }))}
        />
      ) : (
        <p className="dv-quiet dv-bars-note">{t('dvNoSplit')}</p>
      )}
    </Card>
  )
}

export function Strength({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = strength(referrerRows(shared.docs))
  if (!s.known) return <Missing shared={shared} block="links" title={t('dvStrength')} span={4} />
  return (
    <Card title={t('dvStrength')} info={t('dvStrengthInfo')} span={4}>
      <Columns
        label={t('dvStrength')}
        height={180}
        format={(v) => shared.fmt.int(v)}
        items={s.bins.map((v, i) => ({
          label: String(i * 10),
          value: v,
          color: i >= 6 ? 'var(--viz-good)' : i >= 3 ? 'var(--viz-warn)' : 'var(--viz-bad)',
          tip: t('dvAuthority') + ' ' + i * 10 + '–' + (i * 10 + 9),
        }))}
      />
    </Card>
  )
}

type ReferrerRow = ReturnType<typeof referrerRows>[number]
export function Referrers({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const openList = useOpenList()
  const monthText = (day: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(
      Date.parse(day),
    )
  const all = referrerRows(shared.docs)
  if (!all.length) return <Missing shared={shared} block="links" title={t('dvReferrers')} span={6} />
  const rows = [...all].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0)).slice(0, 10)
  const columns: Column<ReferrerRow>[] = [
    {
      id: 'domain',
      title: t('dvDomain'),
      mobile: true,
      sort: (r) => r.domain,
      display: (r) => (
        <span className="dv-kw" title={r.domain}>
          <bdi>{r.domain}</bdi>
        </span>
      ),
    },
    {
      id: 'auth',
      title: t('dvAuthority'),
      numeric: true,
      mobile: true,
      sort: (r) => r.rank ?? -1,
      display: (r) => {
        const v = r.rank === undefined ? null : Math.round(r.rank / 10)
        return <Num text={v === null ? '–' : String(v)} tone={authorityTone(v)} />
      },
    },
    {
      id: 'spam',
      title: t('dvSpam'),
      numeric: true,
      sort: (r) => r.spam ?? -1,
      display: (r) => (
        <Num
          text={r.spam === undefined ? '–' : String(r.spam)}
          tone={spamTone(r.spam)}
          title={t('dvSpamInfo')}
        />
      ),
    },
    {
      id: 'links',
      title: t('dvLinks'),
      numeric: true,
      sort: (r) => r.links,
      display: (r) => (
        <span
          title={
            t('dvFollow') + ' ' + (r.nofollow === undefined ? '–' : shared.fmt.int(r.links - r.nofollow))
          }
        >
          {shared.fmt.int(r.links)}
        </span>
      ),
    },
    {
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? monthText(r.first) : '–'),
    },
  ]
  return (
    <Card
      title={t('dvReferrers')}
      span={6}
      foot={<AllLink count={all.length} open={() => openList('referrers')} />}
    >
      {/* The card leaves the first sighting to the full list, so it never scrolls. */}
      <Table
        caption={t('dvReferrers')}
        rows={rows}
        columns={columns.filter((c) => c.id !== 'first')}
        identify={(r) => r.domain}
      />
      <FullList
        shared={shared}
        list="referrers"
        title={t('dvReferrersAll')}
        server={{
          kind: 'referrer',
          read: (e) => entityRow<ReferrerRow>(e),
          sorts: { domain: 'key', auth: 'rank', spam: 'spam', links: 'links', first: 'first' },
          state: 'current',
        }}
        columns={columns}
        fallback="-auth"
        identify={(r) => r.domain}
        dialog
      />
    </Card>
  )
}

type LinkPageRow = ReturnType<typeof linkPageRows>[number]
export function LinkedPages({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const openList = useOpenList()
  const all = linkPageRows(shared.docs)
  const mixed = new Set(all.map((r) => pageHost(r.url))).size > 1
  if (!all.length) return <Missing shared={shared} block="links" title={t('dvLinkedPages')} span={6} />
  const rows = [...all].sort((a, b) => (b.domains ?? 0) - (a.domains ?? 0)).slice(0, 10)
  const max = Math.max(1, ...all.map((r) => r.domains ?? 0))
  const columns: Column<LinkPageRow>[] = [
    {
      id: 'page',
      title: t('dvPage'),
      mobile: true,
      sort: (r) => r.url,
      display: (r) => (
        <a className="dv-url" href={r.url} target="_blank" rel="noreferrer noopener" title={r.url}>
          {mixed ? pageKey(r.url) : pathOf(r.url) === '/' ? t('dvHome') : pathOf(r.url)}
        </a>
      ),
    },
    {
      id: 'domains',
      title: t('dvRefDomains'),
      numeric: true,
      mobile: true,
      sort: (r) => r.domains ?? -1,
      display: (r) => <CellBar share={(r.domains ?? 0) / max} text={shared.fmt.int(r.domains)} />,
    },
    {
      id: 'links',
      title: t('dvLinks'),
      numeric: true,
      sort: (r) => r.links,
      display: (r) => (
        <span
          title={
            t('dvFollow') + ' ' + (r.nofollow === undefined ? '–' : shared.fmt.int(r.links - r.nofollow))
          }
        >
          {shared.fmt.int(r.links)}
        </span>
      ),
    },
    {
      id: 'status',
      title: t('dvStatus'),
      numeric: true,
      sort: (r) => r.status ?? 0,
      display: (r) => (
        <Num
          text={r.status ? String(r.status) : '–'}
          tone={!r.status ? 'neutral' : r.status >= 400 ? 'bad' : r.status >= 300 ? 'warn' : 'good'}
        />
      ),
    },
  ]
  const full: Column<LinkPageRow>[] = [
    ...columns,
    {
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? formatDay(r.first, locale) : '–'),
    },
  ]
  return (
    <Card
      title={t('dvLinkedPages')}
      span={6}
      foot={<AllLink count={all.length} open={() => openList('linkPages')} />}
    >
      <Table caption={t('dvLinkedPages')} rows={rows} columns={columns} identify={(r) => r.url} />
      <FullList
        shared={shared}
        list="linkPages"
        title={t('dvLinkedPages')}
        rows={all}
        // The profile pages the whole domain. A folder or page is cut here.
        server={
          shared.target
            ? undefined
            : {
                kind: 'linkPage',
                read: (e) => entityRow<LinkPageRow>(e),
                sorts: { page: 'key', domains: 'domains', links: 'links', first: 'first' },
                state: 'current',
              }
        }
        sorts={Object.fromEntries(full.flatMap((c) => (c.sort ? [[c.id, c.sort]] : [])))}
        text={(r) => r.url}
        tools={
          shared.target && (
            <SavedNote shared={shared} count={all.length} saved={shared.docs.target?.links} />
          )
        }
        columns={full}
        fallback="-domains"
        identify={(r) => r.url}
        dialog
      />
    </Card>
  )
}

export function LinksInField({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const list = shared.field.filter((e) => e.domains !== null)
  if (list.length < 2)
    return <Missing shared={shared} block="links" title={t('dvLinksInField')} span={6} />
  const sorted = [...list].sort((a, b) => b.domains! - a.domains!)
  return (
    <Card
      title={t('dvLinksInField')}
      info={t('dvLinksInFieldInfo')}
      span={6}
      tools={<EditCompare shared={shared} />}
    >
      <BarList
        slots={8}
        rows={sorted.map((e) => ({
          key: e.domain,
          label: e.self ? <b>{e.domain}</b> : <bdi>{e.domain}</bdi>,
          value: e.domains!,
          text: shared.fmt.big(e.domains),
          sub: e.authority === null ? '' : t('dvAuthorityShort', { value: e.authority }),
          color: e.self ? 'var(--viz-self)' : 'var(--viz-rival-1)',
          title: e.domain,
        }))}
      />
    </Card>
  )
}

export function Health({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const s = linkSummary(shared.docs)
  if (!s) return <Missing shared={shared} block="links" title={t('dvHealth')} span={6} />
  const items: {
    key: string
    label: string
    text: string
    tone?: 'good' | 'warn' | 'bad' | 'neutral'
    title?: string
  }[] = [
    {
      key: 'spam',
      label: t('dvSpam'),
      text: s.spam === undefined ? '–' : String(s.spam),
      tone: spamTone(s.spam),
      title: t('dvSpamInfo'),
    },
    {
      key: 'broken',
      label: t('dvBroken'),
      text: shared.fmt.int(s.broken),
      tone: (s.broken ?? 0) > 0 ? 'warn' : 'good',
    },
    {
      key: 'brokenPages',
      label: t('dvBrokenPages'),
      text: shared.fmt.int(s.brokenPages),
      tone: (s.brokenPages ?? 0) > 0 ? 'warn' : 'good',
    },
    { key: 'pages', label: t('dvLinkingPages'), text: shared.fmt.big(s.pages) },
    { key: 'ips', label: t('dvIps'), text: shared.fmt.big(s.ips) },
    { key: 'subnets', label: t('dvSubnets'), text: shared.fmt.big(s.subnets) },
    { key: 'nofollowDomains', label: t('dvNofollowDomains'), text: shared.fmt.big(s.nofollowDomains) },
    { key: 'first', label: t('dvFirstSeen'), text: s.first ? formatDay(s.first, locale) : '–' },
  ]
  return (
    <Card title={t('dvHealth')} info={t('dvHealthInfo')} span={6}>
      <dl className="dv-grid-facts">
        {items.map((i) => (
          <div key={i.key}>
            <dt>{i.label}</dt>
            <dd>
              <Num text={i.text} tone={i.tone ?? 'neutral'} title={i.title} />
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}
