import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Badge, Button, Field, Notice, Panel, Select, Tabs } from '@crawlfoundry/ui'
import { displayDate, useSessionPage, type Search } from './context.ts'
import { range } from './analytics-labels.ts'
import { Counts, LinkQuality, Profile, evidenceLabel } from './backlinks-overview.tsx'
import { evidence, linkQuality, pairCount, profile, type Evidence } from './backlinks-analysis.ts'
import { ImportedQuality } from './backlinks-market.tsx'
import { LinkListing, linkStatuses, linkViewNames, type ListProps } from './backlinks-listing.tsx'
import { linkDate, TargetReview, type LinkRecord } from './backlinks-proof.tsx'
import {
  auditCoverage,
  affectedTargets,
  auditStates,
  httpState,
  targetState,
  type AuditState,
  type LinkAudit,
} from './backlinks-audit.ts'
import {
  linksFor,
  reportStart,
  linkContext,
  linkFilter,
  targetName,
  statusOptions,
  followOptions,
  views,
  type Backlink,
  type LinkTarget,
  type LinkView,
} from './backlinks-data.ts'

const focusLabels = {
  from: 'blSource',
  destination: 'blDestination',
  to: 'blDestination',
  domain: 'blDomain',
  text: 'blAnchor',
} as const
const auditLabels = {
  broken: 'blBroken',
  error: 'blErrors',
  ok: 'blOk',
  redirect: 'blRedirects',
  unmeasured: 'blUnmeasured',
} as const
const attributes = {
  any: 'blAny',
  follow: 'blFollow',
  nofollow: 'blNoFollow',
  unknown: 'blUnknown',
} as const

export function ChangedLinks({
  earlier,
  current,
  changes,
  unit,
}: {
  earlier: LinkRecord
  current: LinkRecord
  changes: { added: Backlink[]; removed: Backlink[] }
  unit: 'pair' | 'domain'
}) {
  const { t, locale } = useSessionPage()
  const [selected, choose] = useState<keyof typeof changes>()
  const [page, change] = useState(1)
  const [term, find] = useState('')
  const record = selected === 'added' ? current : earlier
  const domains = unit === 'domain'
  const count = domains ? (rows: Backlink[]) => new Set(rows.map((row) => row.domain)).size : pairCount
  const labels = domains
    ? ({ added: 'blAddedDomains', removed: 'blRemovedDomains' } as const)
    : ({ added: 'blAddedPairs', removed: 'blRemovedPairs' } as const)
  const listing: ListProps = {
    nested: true,
    record,
    rows: selected ? linkFilter(changes[selected], 'all', 'any', term) : [],
    page,
    change,
    file: ['backlinks', current.list.domain, earlier.list.date, current.list.date, unit, selected].join(
      '-',
    ),
  }
  return (
    <div className="feature-pad stack compact bl-changes">
      <div className="feature-row">
        {(['added', 'removed'] as const).map((key) => (
          <Button
            key={key}
            aria-expanded={key === selected}
            disabled={!changes[key].length}
            onClick={() => {
              change(1)
              find('')
              choose(key === selected ? undefined : key)
            }}
          >
            {t(labels[key], { count: count(changes[key]) })}
          </Button>
        ))}
      </div>
      {selected && (
        <div className="bl-results">
          <div className="feature-row split">
            <strong>{t('blDate', { date: linkDate(record.list.date, locale) })}</strong>
            <Field
              label={t('blSearchChanges')}
              value={term}
              maxLength={128}
              change={(value) => {
                change(1)
                find(value)
              }}
            />
          </div>
          {!domains && count(changes[selected]) !== changes[selected].length && (
            <p className="sub">
              {t('blSamePair', { count: changes[selected].length, pairs: count(changes[selected]) })}
            </p>
          )}
          <div className="bl-table feature-data" key={JSON.stringify([selected, term])}>
            <LinkListing view={domains ? 'domain' : 'links'} {...listing} />
          </div>
        </div>
      )}
    </div>
  )
}

function TargetChecks({
  audit,
  rows,
  open,
  children,
}: {
  audit: LinkAudit | undefined
  rows: Backlink[]
  open: (status: AuditState) => void
  children: ReactNode
}) {
  const { t, locale } = useSessionPage()
  const { counts, total, measured } = auditCoverage(rows, audit)
  if (!total) return null
  return (
    <Panel title={t(audit ? 'blAudit' : 'blLinkChecks')}>
      <div className="feature-pad stack compact">
        <div className="feature-row">
          <strong>{t(audit ? 'blCoverage' : 'blReportedCoverage', { count: measured, total })}</strong>
          <span className="sub">
            {audit
              ? displayDate(audit.summary.checkedAt, locale)
              : linkDate(rows[0]?.imported?.date ?? null, locale)}
          </span>
          {audit?.summary.coverage === 'partial' && <Badge tone="amber">{t('partial')}</Badge>}
        </div>
        <div className="feature-row">
          {auditStates.map(
            (state) =>
              counts[state] > 0 && (
                <Button key={state} onClick={() => open(state)}>
                  {t(!audit && state === 'broken' ? 'blBrokenLinks' : auditLabels[state])}
                  <Badge tone={state === 'broken' ? 'red' : state === 'error' ? 'amber' : 'neutral'}>
                    {counts[state].toLocaleString(locale)}
                  </Badge>
                </Button>
              ),
          )}
        </div>
        <p className="sub">
          {t(audit ? 'blAuditNote' : 'blReportedNote')} {counts.broken > 0 && t('blFix')}
        </p>
        {children}
      </div>
    </Panel>
  )
}

export function BacklinkReport({
  list,
  checks,
  title,
  target,
  audit,
  auditStatus,
}: LinkRecord & {
  target: LinkTarget
  audit?: LinkAudit | undefined
  auditStatus?: ReactNode
}) {
  const { t, locale, site, path, go, search } = useSessionPage()
  const { host, path: prefix, scope } = target
  const imported = list.kind === 'marketLinks'
  const period = search.zeit ?? '30'
  const start = reportStart(list, period)
  const rows = useMemo(
    () => linksFor(list, { host, path: prefix, ...(scope ? { scope } : {}) }, period, start),
    [list, host, prefix, scope, period, start],
  )
  const quality = useMemo(() => linkQuality(rows, list.domain), [rows, list.domain])
  const targets = useMemo(
    () => (imported || audit ? affectedTargets(rows, audit) : []),
    [rows, audit, imported],
  )
  const activity = useMemo(
    () => profile(rows, list.domain, list.date, period, start),
    [rows, list.domain, list.date, period, start],
  )
  const [filter, searchText] = useState('')
  const [focus, show] = useState<Evidence>()
  const table = useRef<HTMLDivElement>(null)
  const view = views.find((v) => v === search.report) ?? 'links'
  const status = statusOptions.find((v) => v === search.status) ?? 'all'
  const follow = followOptions.find((v) => v === search.rule) ?? 'any'
  const health = auditStates.find((v) => v === search.filter)
  const matches = linkFilter(evidence(rows, list.domain, focus), status, follow, filter)
  const shown = health
    ? matches.filter(
        (r) => (imported ? httpState(r.imported?.status) : audit && targetState(audit, r.to)) === health,
      )
    : matches
  function update(patch: Search, replace = false) {
    go(
      path,
      {
        ...(path === '/backlinks' && site ? { site: site.workspaceId } : { tool: 'links' }),
        ...(imported
          ? {
              term: search.term,
              ansicht: 'links',
              linkDoc: search.linkDoc,
              marketDoc: search.marketDoc,
            }
          : // The website's own saved list keeps its view, not the entry.
            { ansicht: path === '/backlinks' ? 'bestand' : undefined, entry: search.entry }),
        ...linkContext(search),
        linkScope: scope,
        url: search.url ? targetName(target) : undefined,
        report: view,
        status: status === 'all' ? undefined : status,
        rule: follow === 'any' ? undefined : follow,
        filter: health,
        linkSort: search.linkSort,
        direction: search.direction,
        ...patch,
      },
      replace,
    )
  }
  const options: ListProps = {
    rows: shown,
    record: { list, title, checks },
    related: {
      filter: (field) => open('links', {}, field),
      mixed: (url) => targets.some((item) => item.url === url && item.mixed),
    },
    audit,
    file: `backlinks-${list.domain}-${list.date}-${period}-${view}`,
    page: search.page ?? 1,
    change: (page, sort) =>
      update({
        page,
        ...(sort ? { linkSort: sort.column, direction: sort.descending ? 'desc' : 'asc' } : {}),
      }),
  }
  const filters = status !== 'all' || follow !== 'any' || !!filter || !!focus || !!health
  const reset = {
    status: undefined,
    rule: undefined,
    filter: undefined,
    linkSort: undefined,
    direction: undefined,
  }
  function clear() {
    searchText('')
    show(undefined)
    update(reset)
  }
  function open(
    report: LinkView,
    query: Pick<Search, 'status' | 'rule' | 'filter'> = {},
    field?: Evidence,
  ) {
    searchText('')
    show(field)
    update({ ...reset, report, ...query })
    table.current?.focus({ preventScroll: true })
    table.current?.scrollIntoView({ block: 'start' })
  }
  const selection = JSON.stringify([view, status, follow, filter, focus, health, audit?.summary.auditId])
  const review = targets.length > 0 && (
    <TargetReview
      targets={targets}
      open={(value) => open('links', { status: 'active' }, { kind: 'destination', value })}
    />
  )
  function renderTable() {
    return (
      <Panel className="feature-data table-panel bl-table">
        <div className="feature-toolbar">
          <Field
            label={t(imported ? 'blImportedFilter' : 'blFilter')}
            placeholder={t(imported ? 'blFindImport' : 'blFilter')}
            value={filter}
            maxLength={128}
            change={(value) => {
              searchText(value)
              if (search.page) update({}, true)
            }}
          />
          <Select
            label={t('blStatus')}
            value={status}
            options={statusOptions.map((value) => ({
              value,
              label: t(value === 'new' ? 'blFirst' : linkStatuses[value]),
            }))}
            change={(value) => update({ status: value })}
          />
          <Select
            label={t('blAttribute')}
            value={follow}
            options={followOptions.map((value) => ({ value, label: t(attributes[value]) }))}
            change={(value) => update({ rule: value })}
          />
          {(audit || imported || health) && (
            <Select
              label={t('blTargetState')}
              value={health ?? ''}
              options={[
                { value: '', label: t('blAllTargets') },
                ...auditStates.map((value) => ({ value, label: t(auditLabels[value]) })),
              ]}
              change={(value) => update({ filter: value || undefined })}
            />
          )}
          {focus && (
            <Button
              icon="close"
              onClick={() => {
                show(undefined)
                update({})
              }}
            >
              {evidenceLabel(focus, t, locale)}
            </Button>
          )}
          {filters && (
            <Button variant="ghost" icon="close" onClick={clear}>
              {t('clearFilters')}
            </Button>
          )}
          {(!health || imported || audit) && (
            <span className="sub" role="status">
              {t('blCount', { count: shown.length, total: rows.length })}
            </span>
          )}
        </div>
        {focus && 'value' in focus && (
          <p className="feature-pad sub bl-focus">
            {t(focusLabels[focus.kind])} · <bdi>{focus.value ?? t('blNoAnchor')}</bdi>
          </p>
        )}
        {(view === 'tld' || view === 'platform') && (
          <p className="feature-pad sub">
            {t(view === 'tld' ? 'blTldNote' : imported ? 'blReportedPlatform' : 'blPlatformNote')}
          </p>
        )}
        {health && !audit && !imported ? (
          <p className="feature-pad sub">{t('blAuditRequired')}</p>
        ) : (
          <LinkListing key={selection} view={view} {...options} />
        )}
      </Panel>
    )
  }

  return (
    <>
      {rows.length === 0 ? (
        <Notice
          icon="search"
          title={t('blEmpty')}
          description={t(
            imported && !list.links.length && !list.partial ? 'blEmptyImport' : 'blEmptyPeriod',
          )}
          action={
            host !== list.domain || prefix || (scope && scope !== 'domain') ? (
              <Button onClick={() => update({ ...reset, url: list.domain, linkScope: undefined })}>
                {t('blReturn', { domain: list.domain })}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="stack compact" title={t('blTotals', { target: targetName(target) })}>
            <Counts
              quality={quality}
              activity={activity}
              partial={list.partial}
              open={(key) =>
                key === 'domains' ? open('domain', { status: 'active' }) : open('links', { status: key })
              }
            />
          </div>
          <Profile
            count={rows.length}
            activity={activity}
            period={range(t, locale, { from: activity.start, to: list.date })}
            open={(filter) => open('links', {}, filter)}
          />
          <LinkQuality
            quality={quality}
            open={(filter) => open('links', { status: 'active' }, filter)}
            attribute={(rule) => open('links', { status: 'active', rule })}
          />
          {imported ? (
            <div className="feature-pair bl-pair">
              <ImportedQuality
                rows={rows}
                open={(filter) =>
                  open('links', { status: filter.kind === 'highLoss' ? 'lost' : 'active' }, filter)
                }
              />
              <TargetChecks
                rows={rows}
                audit={undefined}
                open={(filter) => open('links', { status: 'active', filter })}
              >
                {review}
              </TargetChecks>
            </div>
          ) : audit ? (
            <TargetChecks
              rows={rows}
              audit={audit}
              open={(filter) => open('to', { status: 'active', filter })}
            >
              {review}
            </TargetChecks>
          ) : (
            auditStatus
          )}
          <div className="stack bl-results" ref={table} tabIndex={-1}>
            <Tabs
              label={t('blMode')}
              selected={view}
              items={views.map((id) => ({ id, label: t(linkViewNames[id]) }))}
              change={(report) => update({ report, linkSort: undefined, direction: undefined })}
            />
            {renderTable()}
          </div>
          {/* What the report lacks stands once at the bottom, with the data date. */}
          {!imported && !audit && !auditStatus && <p className="page-stand">{t('blNoAudit')}</p>}
        </>
      )}
    </>
  )
}
