import { useState, type ReactNode } from 'react'
import { DetailHeading } from './audit-detail-layout.tsx'
import {
  Rule,
  supportedProfiles,
  type AuditDetails,
  type Observations,
} from '@crawlfoundry/contracts/evidence'
import type { RunInfo } from '@crawlfoundry/contracts/reader'
import { LevelBadge, levelTone, useFindingActions } from './findings.tsx'
import { Measurement, advice } from './evidence.tsx'
import { GoogleAiPage } from './search-ai.tsx'
import { useSearchData } from './content-source.tsx'
import { useAuditMonitoring } from './audit-performance.tsx'
import { VisitorMeasurements } from './visitor-vitals-page.tsx'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import {
  Button,
  DataTable,
  Panel,
  Tabs,
  Icon,
  State,
  ToolButton,
  type Tone,
  type ToolAnswer,
} from '@crawlfoundry/ui'
import { displayDate, usePage, type Search } from './context.ts'
import { InspectionForPage } from './google-index-history.tsx'
import { AuditFacts, FocusLinks, MarkupExplanation } from './audit-pages.tsx'
import { useInsights, type Insight } from './audit-state.tsx'
import { authorityScore } from './audit-depth.tsx'
import { SourceOpportunities, needsSources } from './audit-opportunities.tsx'
import { PageStepper } from './audit-page-nav.tsx'
import { PageChecks } from './audit-page-checks.tsx'
import { PageTechnical } from './audit-page-technical.tsx'
import { RepeatedLinks } from './audit-repeated-links.tsx'
import { ExternalTargets } from './audit-external-links.tsx'
import { PageAssets } from './audit-page-assets.tsx'
import { FocusLists } from './audit-link-explorer.tsx'
import { indexTone } from './audit-page-explorer.tsx'
import {
  agentBrief,
  incomingCheck,
  indexability,
  pageChanges,
  pageIssueComparison,
  severityCounts,
} from '@crawlfoundry/contracts/audit-export'

function ClickPath({ data, partial }: { data: Insight<'page'>; partial: boolean }) {
  const { t, site, openSite, locale } = usePage()
  const { route, page, auditId } = data
  const graph = page.graph
  const authority = graph?.authority
  const noSource = incomingCheck(page) === 'sample'
  return (
    <Panel
      className="ax-path"
      title={t('auGraph')}
      tools={
        <div className="actions">
          <FocusLinks auditId={auditId} row={page} side="in">
            {t('incoming')}
          </FocusLinks>
          <FocusLinks auditId={auditId} row={page} side="out">
            {t('outgoing')}
          </FocusLinks>
        </div>
      }
    >
      {route?.length ? (
        <div className="audit-route">
          <h3>{t('auCrawlPath')}</h3>
          <ol>
            {route.map((step) => (
              <li key={step.urlId}>
                {step.urlId === page.urlId ? (
                  <bdi aria-current="page">{step.path}</bdi>
                ) : (
                  <Button
                    variant="link"
                    className="audit-url"
                    aria-label={t('auPathStep') + ' · ' + step.path}
                    onClick={() =>
                      openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: step.urlId })
                    }
                  >
                    <bdi>{step.path}</bdi>
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </div>
      ) : graph?.depth === null ? (
        <p className="audit-foot sub">
          {t(partial || noSource ? 'axGap_sample' : 'auCrawlUnreachable')}
        </p>
      ) : graph && graph.depth >= 24 ? (
        <p className="audit-foot sub">{t('auPathLimit')}</p>
      ) : null}
      {graph && (
        <AuditFacts
          items={[
            [t('auDepth'), graph.depth ?? t('auNoPath')],
            [t('auOtherSources'), graph.sources],
            [t('auContentSources'), graph.contentSources ?? null],
            [t('auOtherTargets'), graph.destinations],
            ...(authority === undefined
              ? []
              : [
                  [
                    t('auAuthority'),
                    authority === null
                      ? t('auAuthorityUnrated')
                      : t('auAuthorityValue', { value: authorityScore(authority, locale) }),
                  ] as [string, string],
                ]),
          ]}
        />
      )}
      {graph && graph.depth !== 0 && graph.contentSources !== undefined && (
        <p className="audit-body">
          {graph.sources
            ? t('auReachPage', { sources: graph.sources, content: graph.contentSources }) +
              ' ' +
              t(
                !graph.contentSources
                  ? 'auReachNextNoContent'
                  : graph.sources === 1
                    ? 'auReachNextOneSource'
                    : 'auReachPageFine',
              )
            : t(
                noSource
                  ? 'axNoSampleSource'
                  : graph.fromSitemap
                    ? 'auReachPageSitemap'
                    : 'auReachPageNone',
              )}
        </p>
      )}
      {/* The 0-100 internal authority always comes with what it means and what to do. */}
      {authority !== undefined && (
        <p className="audit-body">
          {t(authority === null ? 'auAuthorityPageNone' : 'auAuthorityPageNote')}
          {partial && ' ' + t('auAuthoritySample')}
        </p>
      )}
    </Panel>
  )
}

function EarlierPages({ data }: { data: Insight<'page'> }) {
  const { t, site, locale, openSite } = usePage()
  if (!data.prior.length)
    return (
      <Panel title={t('auComparablePages')}>
        <p className="audit-body sub">{t('auUrlPrevious')}</p>
      </Panel>
    )
  const compare = (old: number | null | undefined, now: number | null | undefined) =>
    old == null ? (
      '–'
    ) : now != null && now !== old ? (
      <span className="audit-change-value">
        {old.toLocaleString(locale)} → <strong>{now.toLocaleString(locale)}</strong>
      </span>
    ) : (
      old.toLocaleString(locale)
    )
  const schema = (p: PageInsight | null) => {
    const markup = p?.facts?.structured
    if (!markup) return '–'
    return markup.types.length ? markup.types.join(', ') : markup.blocks ? t('auNoType') : t('auWithout')
  }
  return (
    <Panel className="audit-table audit-timeline" title={t('auComparablePages')}>
      <DataTable
        caption={t('auNextCrawl')}
        rows={data.prior}
        identify={(row) => row.run.auditId}
        empty={null}
        columns={[
          {
            id: 'checked',
            title: t('checkedAt'),
            mobile: true,
            display: ({ run, page }) =>
              page ? (
                <Button
                  variant="link"
                  aria-label={t('auPagePrevious') + ' · ' + displayDate(run.checkedAt, locale)}
                  onClick={() =>
                    openSite(site, '/audit', { ansicht: 'urls', report: run.auditId, url: page.urlId })
                  }
                >
                  {displayDate(run.checkedAt, locale)}
                </Button>
              ) : (
                displayDate(run.checkedAt, locale)
              ),
          },
          {
            id: 'http',
            title: t('httpShort'),
            display: ({ page }) => compare(page?.status, data.page.status),
          },
          {
            id: 'issues',
            title: t('findings'),
            mobile: true,
            numeric: true,
            display: ({ page }) =>
              !page
                ? t('auUrlNotChecked')
                : pageIssueComparison(page, data.page).gap
                  ? t('axNotComparable')
                  : compare(page.issues.length, data.page.issues.length),
          },
          {
            id: 'words',
            title: t('auWords'),
            numeric: true,
            display: ({ page }) => compare(page?.facts?.content?.words, data.page.facts?.content?.words),
          },
          {
            id: 'incoming',
            title: t('incoming'),
            numeric: true,
            display: ({ page }) => compare(page?.incoming, data.page.incoming),
          },
          { id: 'markup', title: 'JSON-LD', mobile: true, display: ({ page }) => schema(page) },
          {
            id: 'fields',
            title: t('auFieldFilter'),
            numeric: true,
            display: ({ page }) => {
              const previous = page?.facts?.structured
              const latest = data.page.facts?.structured
              const before = previous?.profiles
              if (!before || !previous || (!before.checked && !before.affected)) return '–'
              const now = latest?.profiles
              const comparable =
                latest &&
                now &&
                before.version === now.version &&
                !before.limited &&
                !now.limited &&
                before.checked === now.checked &&
                supportedProfiles.filter((type) => previous.types.includes(type)).length === 1 &&
                supportedProfiles.every(
                  (type) => previous.types.includes(type) === latest.types.includes(type),
                )
              return compare(before.affected, comparable ? now.affected : null)
            },
          },
        ]}
      />
    </Panel>
  )
}

function PageMeasurements({ path }: { path: string }) {
  const { site, generation } = usePage()
  const data = useAuditMonitoring(true)
  const source = data.data?.source
  const report = source?.snapshot
  if (
    data.isError ||
    source?.restored ||
    source?.loading ||
    source?.failure ||
    !source?.fetchedAt ||
    report?.kind !== 'traffic' ||
    data.data?.canRefresh !== true
  )
    return null
  const scope = [
    generation,
    site.workspaceId,
    site.accessRevision,
    site.revision,
    source.id,
    source.fetchedAt,
    source.provider,
    source.target,
    report.measuredThrough,
    path,
  ].join('/')
  return <VisitorMeasurements key={scope} data={report} source={source} canRefresh focus={path} />
}

type Detail = NonNullable<Search['auditDetail']>

// One compact line per finding: severity, rule, evidence and the action on the right.
function PageFindings({
  findings,
  technical,
  auditId,
  version,
}: {
  findings: AuditDetails['pages'][number]['findings']
  technical: Observations['technical']
  auditId: AuditId
  version: number | null
}) {
  const { t } = usePage()
  const { error, action } = useFindingActions(auditId, findings.length > 0, version)
  return (
    <>
      {error}
      <Panel className="ax-findings">
        {findings.map((item) => (
          <div className={'ax-finding ' + levelTone(item.rule)} key={item.rule}>
            <LevelBadge rule={item.rule} />
            <div className="ax-finding-main">
              <strong>{t(item.rule)}</strong>
              <Measurement value={item} technical={technical} />
              <span className="sub">{t(advice(item.rule))}</span>
            </div>
            {action(item)}
          </div>
        ))}
      </Panel>
    </>
  )
}

function CopyForAgent({
  url,
  page,
  checkedAt,
}: {
  url: string
  page: PageInsight | undefined
  checkedAt: number
}) {
  const { t } = usePage()
  const [answer, tell] = useState<ToolAnswer | null>(null)
  return (
    <ToolButton
      icon="copy"
      label={t('axCopyAgent')}
      answer={answer}
      disabled={!page}
      onClick={() => {
        if (!page) return
        navigator.clipboard.writeText(agentBrief({ url, page, checkedAt })).then(
          () => tell({ good: true, text: t('axCopied') }),
          () => tell({ good: false, text: t('axCopyFailed') }),
        )
      }}
    />
  )
}

// Key figures of the page. Every figure opens the tab that explains it.
function PageFigures({
  page,
  insight,
  clicks,
  go,
}: {
  page: AuditDetails['pages'][number]
  insight: PageInsight | undefined
  clicks: number | undefined
  go: (detail: Detail) => void
}) {
  const { t, locale } = usePage()
  const { error, warning } = severityCounts(page.findings.map((item) => item.rule))
  const state = insight ? indexability(insight) : null
  const minimum = insight?.facts?.links?.incomingMinimum
  const graph = insight?.graph
  const incoming = insight && incomingCheck(insight)
  const sources = insight?.facts?.links?.incoming
  const complete = sources !== undefined && sources === graph?.sources
  const number = (value: number | null | undefined) =>
    value == null ? '–' : value.toLocaleString(locale)
  const items: [string, ReactNode, Tone, Detail][] = [
    [t('findings'), number(error + warning), error ? 'red' : warning ? 'amber' : 'teal', 'findings'],
    ...(page.status === null
      ? []
      : ([[t('httpShort'), page.status, page.status >= 400 ? 'red' : 'teal', 'content']] as [
          string,
          ReactNode,
          Tone,
          Detail,
        ][])),
    [
      t('axIndexability'),
      state ? t(`axIndex_${state}`) : '–',
      state ? indexTone[state] : 'neutral',
      'content',
    ],
    [t('auWords'), number(insight?.facts?.content?.words), 'neutral', 'content'],
    [
      t('axIn'),
      minimum === undefined ? number(page.incoming) : t('auIncomingAtLeast', { count: minimum }),
      incoming === 'absent' ? 'amber' : 'neutral',
      'links',
    ],
    [t('axOut'), number(page.outgoing), 'neutral', 'links'],
    [
      t('axClickDepth'),
      graph ? (graph.depth ?? t(complete ? 'auUnreachable' : 'axNoChecks')) : '–',
      complete && graph?.depth === null ? 'amber' : 'neutral',
      'links',
    ],
    [
      t('auAuthority'),
      graph?.authority == null ? '–' : authorityScore(graph.authority, locale),
      'neutral',
      'links',
    ],
    ...(clicks === undefined
      ? []
      : ([[t('auSearchClicks'), number(clicks), 'neutral', 'overview']] as [
          string,
          ReactNode,
          Tone,
          Detail,
        ][])),
  ]
  return (
    <div className="ax-figures ax-page-figures">
      {items.map(([label, value, tone, detail]) => (
        <Button key={label} variant="ghost" className={'ax-figure ' + tone} onClick={() => go(detail)}>
          <strong className={typeof value === 'string' && /\p{L}/u.test(value) ? 'ax-word' : undefined}>
            {value}
          </strong>
          <span>{label}</span>
        </Button>
      ))}
    </div>
  )
}

export function PageObservations({ run, page }: { run: RunInfo; page: AuditDetails['pages'][number] }) {
  const { t, site, search, locale, openSite } = usePage()
  const summary = run.summary
  const auditId = summary.auditId
  const current = site.latest?.auditId === auditId && summary.source !== 'sample'
  const detail: Detail = search.auditDetail ?? 'overview'
  const query = useInsights(auditId, { part: 'page', focus: page.urlId })
  const searchData = useSearchData(current && site.indicators?.search ? summary : undefined)
  const report = searchData.stale ? null : searchData.report
  const clicks = report && !page.host ? searchData.values(page.path).row?.clicks : undefined
  const insight = query.data?.page
  const facts = insight?.facts
  const origin = Rule.safeParse(search.rule).data
  const depth = search.auditMap === 'depth'
  const list: Search = depth
    ? {
        ansicht: 'links',
        report: auditId,
        auditMap: 'depth',
        auditFolder: search.auditFolder,
        filter: search.filter,
        page: search.page,
      }
    : { ...search, report: auditId, url: undefined, auditDetail: undefined }
  const parent = origin
    ? {
        name: t(origin),
        to: { ansicht: 'findings' as const, report: auditId, rule: origin, cursor: search.cursor },
      }
    : depth
      ? { name: t('fdStructure'), to: list }
      : { name: t(search.ansicht === 'daten' ? 'auStructured' : 'auditPages'), to: list }
  const go = (id: Detail) =>
    openSite(site, '/audit', {
      ...search,
      report: auditId,
      auditDetail: id === 'overview' ? undefined : id,
    })
  const missing = query.status ?? (
    <Panel>
      <p className="audit-foot sub">{t('auNoEntry')}</p>
    </Panel>
  )
  // A public HTTPS crawl names its origin even when the workspace stores none.
  const pageOrigin = page.host
    ? 'https://' + page.host
    : (site.origin ??
      (summary.source === 'http' && summary.publicHttps ? 'https://' + site.domain : null))
  const address = pageOrigin ? pageOrigin + page.path : page.path
  const previous = query.data?.prior.find((item) => item.page)?.page
  const changes = insight && previous ? pageChanges(previous, insight).length : undefined
  const tech = facts?.technical
  const count = (value: number | undefined) =>
    value === undefined ? {} : { count: value.toLocaleString(locale) }
  function measurements() {
    return (
      <>
        {detail === 'performance' && (
          <>
            {current && !page.host && site.modules?.includes('monitoring') && (
              <PageMeasurements path={page.path} />
            )}
            {page.host && facts?.relations?.assets && <p className="sub">{t('auOtherHostFiles')}</p>}
            {facts ? (
              <PageAssets
                facts={facts}
                origin={pageOrigin}
                preview={
                  page.host ? undefined : { workspaceId: site.workspaceId, auditId, urlId: page.urlId }
                }
              />
            ) : (
              missing
            )}
          </>
        )}
        {detail === 'structure' && (facts ? <MarkupExplanation facts={facts.structured} /> : missing)}
        {detail === 'history' && (query.data ? <EarlierPages data={query.data} /> : missing)}
        {detail === 'content' &&
          (facts && insight ? (
            <PageTechnical facts={facts} page={insight} auditId={auditId} version={run.ruleVersion} />
          ) : (
            missing
          ))}
      </>
    )
  }

  function links() {
    return (
      <>
        {detail === 'links' && (
          <>
            {query.data ? (
              <>
                <ClickPath data={query.data} partial={summary.coverage === 'partial'} />
                <FocusLists auditId={auditId} urlId={page.urlId} />
                {needsSources(query.data.page) && (
                  <SourceOpportunities
                    key={auditId + '/' + page.urlId}
                    page={query.data.page}
                    summary={summary}
                  />
                )}
              </>
            ) : (
              <>
                <FocusLists auditId={auditId} urlId={page.urlId} />
                {missing}
              </>
            )}
          </>
        )}
      </>
    )
  }

  function findings() {
    return (
      <>
        {detail === 'findings' && <RepeatedLinks links={facts?.links?.repeated} />}
        {detail === 'findings' && <ExternalTargets facts={facts} />}
        {detail === 'findings' &&
          (page.findings.length ? (
            <PageFindings
              findings={page.findings}
              technical={tech}
              auditId={auditId}
              version={run.normalization === 1 ? run.ruleVersion : null}
            />
          ) : (
            <Panel>
              <State kind="success" title={t('axCheckOk')} description={t('auUrlNone')} />
            </Panel>
          ))}
      </>
    )
  }

  function overview() {
    return (
      <>
        {detail === 'overview' &&
          (insight ? (
            <PageChecks
              data={query.data}
              page={insight}
              version={run.ruleVersion}
              go={(id) => go(id ?? 'overview')}
            />
          ) : (
            missing
          ))}
        {detail === 'overview' &&
          current &&
          !page.host &&
          site.modules?.includes('googleSearch') &&
          site.indicators?.search?.management?.permitted === true && (
            <InspectionForPage path={page.path} />
          )}
      </>
    )
  }

  return (
    <div className="stack ax-detail">
      <DetailHeading
        parent={parent}
        run={summary}
        title={<bdi>{facts?.title ?? page.path}</bdi>}
        hint={address}
        actions={
          <>
            {pageOrigin && (
              <a
                className="btn plain icon-only"
                href={address}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('axOpenUrl')}
                title={t('axOpenUrl')}
              >
                <Icon name="external" />
              </a>
            )}
            <CopyForAgent url={address} page={insight} checkedAt={summary.checkedAt} />
            <PageStepper auditId={auditId} urlId={page.urlId} />
          </>
        }
      />
      <PageFigures page={page} insight={insight} clicks={report ? clicks : undefined} go={go} />
      {report && !page.host && <GoogleAiPage state={searchData.query.data} address={page.path} />}
      <Tabs<Detail>
        label={t('auUrlTabs')}
        selected={detail}
        items={[
          { id: 'overview', label: t('overview') },
          { id: 'findings', label: t('findings'), ...count(page.findings.length) },
          { id: 'links', label: t('auLinks'), ...count(page.incoming + page.outgoing) },
          {
            id: 'performance',
            label: t('auResources'),
            ...count(tech ? tech.images + tech.scripts + tech.stylesheets : undefined),
          },
          { id: 'structure', label: t('axSchema'), ...count(facts?.structured?.types.length) },
          { id: 'history', label: t('axChanges'), ...count(changes) },
          { id: 'content', label: t('axTechnical') },
        ]}
        change={go}
      />
      {overview()}
      {findings()}
      {links()}
      {measurements()}
    </div>
  )
}
