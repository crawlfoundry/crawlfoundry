import { useState, type ReactNode } from 'react'
import { contentWordMinimum } from '@crawlfoundry/contracts/page-relations'
import { DetailHeading } from './audit-detail-layout.tsx'
import { auditSourceLabel } from './audit-source.ts'
import { Rule, supportedProfiles, type AuditDetails } from '@crawlfoundry/contracts/evidence'
import type { RunInfo } from '@crawlfoundry/contracts/reader'
import { FindingCards } from './findings.tsx'
import { useSearchData } from './content-source.tsx'
import { measuredWindow } from './monitor-report-data.ts'
import { range } from './analytics-labels.ts'
import { useAuditMonitoring } from './audit-performance.tsx'
import { VisitorMeasurements } from './visitor-vitals-page.tsx'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { Observations } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, DataTable, Panel, Tabs, type Tone } from '@crawlfoundry/ui'
import { displayDate, usePage, type Search } from './context.ts'
import { InspectionForPage } from './google-index-history.tsx'
import { AuditFacts, FocusLinks, MarkupExplanation } from './audit-pages.tsx'
import { useInsights, type Insight } from './audit-state.tsx'
import { authorityScore } from './audit-depth.tsx'
import { SourceOpportunities, needsSources } from './audit-opportunities.tsx'
import { PageStepper } from './audit-page-nav.tsx'
import { PageChecks, SeverityColumn } from './audit-page-checks.tsx'
import { FocusLists } from './audit-link-explorer.tsx'
import { indexTone } from './audit-page-explorer.tsx'
import { agentBrief, indexability, pageChanges, severityCounts } from './audit-page-facts.ts'

function ProofExamples({ heading, items }: { heading: string; items: [string, string][] }) {
  const { t } = usePage()
  return (
    <>
      <p className="audit-foot">
        <strong>{heading}</strong> · {t('auProofLimit')}
      </p>
      <AuditFacts items={items} />
    </>
  )
}

function Metadata({ facts: f }: { facts: Observations }) {
  const { t } = usePage()
  const tech = f.technical
  const matches = {
    title: t('auTitle'),
    description: t('auMeta'),
    h1: 'H1',
    content: t('auProofContent'),
  }
  return (
    <Panel title={t('auEvidence')}>
      <AuditFacts
        items={[
          ...(f.sitemap ? [['Sitemap', t(`auSitemap_${f.sitemap}`)] as [string, string]] : []),
          ...(f.fromSitemap ? [[t('auFoundVia'), 'Sitemap'] as [string, string]] : []),
          ...(f.renderFailure
            ? [[t('auRenderReason'), t(`auRender_${f.renderFailure}`)] as [string, string]]
            : []),
          [t('auTitle'), f.title ?? (f.titles === 0 ? t('auMissing') : t('auUnmeasured'))],
          [t('auTitleChars'), tech?.titleChars],
          [t('auMeta'), f.description ?? (f.descriptions === 0 ? t('auMissing') : t('auUnmeasured'))],
          [t('auMetaChars'), tech?.descriptionChars],
          ['H1', f.headings],
          [t('auLanguage'), tech?.lang ?? t(f.language ? 'yes' : 'no')],
        ]}
      />
      {f.relations && (
        <AuditFacts
          items={[
            [t('auOtherTitles'), f.relations.title],
            [t('auOtherMeta'), f.relations.description],
            [t('auOtherH1'), f.relations.h1],
            [t('auOtherContent'), f.relations.content],
          ].filter((pair): pair is [string, number] => typeof pair[1] === 'number')}
        />
      )}
      {f.relations?.peers && (
        <ProofExamples
          heading={t('auProofMatching')}
          items={f.relations.peers.map(({ path, fields }) => [
            path,
            fields.map((field) => matches[field]).join(' · '),
          ])}
        />
      )}
      {f.relations?.content && (
        <p className="audit-foot sub">{t('auProofText', { count: contentWordMinimum })}</p>
      )}
    </Panel>
  )
}

function Indexing({
  facts: f,
  auditId,
  version,
}: {
  facts: Observations
  auditId: AuditId
  version: number | null
}) {
  const { t, site, openSite } = usePage()
  const tech = f.technical
  const target = tech?.canonicalPath
  const redirects = f.relations?.redirects
  return (
    <Panel title={t('auIndex')}>
      <AuditFacts
        items={[
          ['noindex', t(f.noindex ? 'yes' : 'no')],
          ['nofollow', tech ? t(tech.nofollow ? 'yes' : 'no') : null],
          [t('auCanonicalStatus'), tech ? t(`auCanonical_${tech.canonical}`) : f.canonicals],
          [
            t('auCanonicalTarget'),
            target && target.length <= 64 ? (
              <Button
                variant="link"
                className="audit-url"
                aria-label={t('auCanonicalLookup') + ' · ' + target}
                onClick={() =>
                  openSite(site, '/audit', { ansicht: 'urls', report: auditId, term: target })
                }
              >
                <bdi>{target}</bdi>
              </Button>
            ) : (
              target
            ),
          ],
          ...(target
            ? [
                [
                  t('auCanonicalResult'),
                  f.relations?.canonical ? t(`auTarget_${f.relations.canonical}`) : t('auNotCaptured'),
                ] as [string, string],
              ]
            : []),
          [t('auViewport'), tech ? t(tech.viewport ? 'yes' : 'no') : null],
          // Older rule sets did not look for a meta refresh.
          [t('auRefresh'), tech && version && version >= 4 ? t(tech.refresh ? 'yes' : 'no') : null],
        ]}
      />
      {redirects && (
        <ProofExamples
          heading={t('auProofRedirects')}
          items={redirects.map(({ path, hops }) => [path, t('auProofHops', { count: hops })])}
        />
      )}
      <p className="audit-foot sub">{t('auIndexNote')}</p>
    </Panel>
  )
}

function ContentEvidence({ facts }: { facts: Observations }) {
  const { t, locale } = usePage()
  const content = facts.content
  return (
    <Panel title={t('auPrimaryContent')}>
      {content ? (
        <>
          <AuditFacts
            items={[
              [t('auWords'), content.words.toLocaleString(locale)],
              [t('auSentences'), content.sentences.toLocaleString(locale)],
              [t('auParagraphs'), content.paragraphs.toLocaleString(locale)],
              [
                t('auLongest'),
                content.paragraphs ? content.longestParagraph.toLocaleString(locale) : null,
              ],
              [t('auSubheadings'), content.subheadings],
              [t('auLists'), content.lists],
            ]}
          />
          <p className="audit-foot sub">{t('auContentNotice')}</p>
        </>
      ) : (
        <p className="audit-foot sub">{t('auNotCaptured')}</p>
      )}
    </Panel>
  )
}

function Resources({ facts }: { facts: Observations }) {
  const { t } = usePage()
  const tech = facts.technical
  // Absent means the run did not measure status. Null means it tried without a usable response.
  const status = (code: number | null) =>
    code === null
      ? t('faAssetUnmeasured')
      : code < 300
        ? 'HTTP ' + code
        : 'HTTP ' +
          code +
          ' · ' +
          t(
            code < 400
              ? 'faAssetRedirect'
              : code === 401 || code === 403 || code === 407
                ? 'faAssetRestricted'
                : 'faAssetError',
          )
  const shown = facts.relations?.assets ?? []
  const measured = shown.some((item) => item.httpStatus !== undefined)
  // Only the shown examples count. Missing statuses and redirects are not error responses.
  const codes = shown.flatMap((item) => (typeof item.httpStatus === 'number' ? [item.httpStatus] : []))
  const errors = codes.filter((code) => code >= 400 && code < 600).length
  return (
    <Panel title={t('auResources')}>
      <AuditFacts
        items={[
          [t('auImages'), tech?.images],
          [t('auAltMissing'), facts.missingAlt],
          [t('auEmptyAlt'), tech?.emptyAlt],
          [t('auUnsized'), tech?.unsizedImages],
          [t('auLazy'), tech?.lazyImages],
          [t('auScripts'), tech?.scripts],
          [t('auStylesheets'), tech?.stylesheets],
        ]}
      />
      {facts.relations?.assets && (
        <>
          <ProofExamples
            heading={t('auProofAsset')}
            items={facts.relations.assets.map((item) => [
              item.path,
              [
                ...(item.kind === 'image'
                  ? [
                      t(`auProofAlt_${item.alt}`),
                      (item.width ?? '–') + ' × ' + (item.height ?? '–'),
                      t(item.lazy ? 'auLazy' : 'auProofStandard'),
                    ]
                  : [t(item.kind === 'style' ? 'auProofStyle' : 'auProofScript')]),
                ...(item.httpStatus === undefined ? [] : [status(item.httpStatus)]),
              ].join(' · '),
            ])}
          />
          {measured && (
            <p className="audit-foot">
              {codes.length
                ? t('auProofStatusCount', { measured: codes.length, total: shown.length, errors })
                : t('auProofStatusNone')}
            </p>
          )}
          <p className="audit-foot sub">{t(measured ? 'auProofSourceMeasured' : 'auProofSource')}</p>
          {measured && <p className="audit-foot sub">{t('faAssetNote')}</p>}
        </>
      )}
      <p className="audit-foot sub">{t('auTechCaution')}</p>
    </Panel>
  )
}

function Languages({ facts }: { facts: Observations }) {
  const { t } = usePage()
  const tech = facts.technical
  return (
    <Panel title={t('auLanguages')}>
      <AuditFacts
        items={[
          ['lang', tech?.lang ?? (facts.language ? t('auUnmeasured') : t('auMissing'))],
          [t('auAlternates'), tech?.alternates],
          ['x-default', tech ? t(tech.defaultAlternate ? 'yes' : 'no') : null],
          [t('auInvalidAlternates'), tech?.invalidAlternates],
          [t('auReturnLinks'), facts.relations?.hreflang?.checked],
          [t('auMissingReturns'), facts.relations?.hreflang?.missing],
          ...(facts.relations?.invalidTargets
            ? [[t('auProofInvalid'), facts.relations.invalidTargets] as [string, number]]
            : []),
          ...(facts.relations?.openTargets
            ? [[t('auProofOpen'), facts.relations.openTargets] as [string, number]]
            : []),
        ]}
      />
      {facts.relations?.alternates && (
        <ProofExamples
          heading={t('auProofLanguage')}
          items={facts.relations.alternates.map(({ path, lang, state, missingReturn }) => [
            path,
            lang +
              ' · ' +
              t(
                state === 'missing'
                  ? 'auProofMissing'
                  : state === 'open'
                    ? 'auProofUnknown'
                    : `auTarget_${state}`,
              ) +
              (missingReturn ? ' · ' + t('auProofMissing') : ''),
          ])}
        />
      )}
      {facts.relations?.unverified && <p className="audit-foot sub">{t('auProofUnverified')}</p>}
      <p className="audit-foot sub">{t('auCodeNotice')}</p>
    </Panel>
  )
}

function ClickPath({ data, partial }: { data: Insight<'page'>; partial: boolean }) {
  const { t, site, openSite, locale } = usePage()
  const { route, page, auditId } = data
  const graph = page.graph
  const authority = graph?.authority
  return (
    <Panel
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
        <p className="audit-foot sub">{t('auCrawlUnreachable')}</p>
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
            : t(graph.fromSitemap ? 'auReachPageSitemap' : 'auReachPageNone')}
        </p>
      )}
      {authority !== undefined && (
        <p className="audit-body">
          {t(authority === null ? 'auAuthorityPageNone' : 'auAuthorityPageNote')}
          {partial && ' ' + t('auAuthoritySample')}
        </p>
      )}
      <p className="audit-foot sub">{t('auInventoryLinksNote')}</p>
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
              page ? compare(page.issues.length, data.page.issues.length) : t('auUrlNotChecked'),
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
      <p className="audit-foot sub">{t('auTimelineInfo')}</p>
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
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  return (
    <Button
      icon="copy"
      disabled={!page}
      onClick={() => {
        if (!page) return
        navigator.clipboard.writeText(agentBrief({ url, page, checkedAt })).then(
          () => setState('done'),
          () => setState('failed'),
        )
      }}
    >
      {t(state === 'done' ? 'axCopied' : state === 'failed' ? 'axCopyFailed' : 'axCopyAgent')}
    </Button>
  )
}

// Key figures of the page. Every figure opens the tab that explains it.
function PageFigures({
  page,
  insight,
  go,
}: {
  page: AuditDetails['pages'][number]
  insight: PageInsight | undefined
  go: (detail: Detail) => void
}) {
  const { t, locale } = usePage()
  const { error, warning } = severityCounts(page.findings.map((item) => item.rule))
  const state = insight ? indexability(insight) : null
  const graph = insight?.graph
  const number = (value: number | null | undefined) =>
    value == null ? '–' : value.toLocaleString(locale)
  const items: [string, ReactNode, Tone, Detail][] = [
    [t('findings'), number(error + warning), error ? 'red' : warning ? 'amber' : 'teal', 'findings'],
    [
      t('httpShort'),
      page.status ?? t('notMeasured'),
      page.status && page.status >= 400 ? 'red' : 'teal',
      'content',
    ],
    [
      t('axIndexability'),
      state ? t(`axIndex_${state}`) : '–',
      state ? indexTone[state] : 'neutral',
      'content',
    ],
    [t('auWords'), number(insight?.facts?.content?.words), 'neutral', 'content'],
    [t('axIn'), number(page.incoming), page.incoming ? 'neutral' : 'amber', 'links'],
    [t('axOut'), number(page.outgoing), 'neutral', 'links'],
    [
      t('axClickDepth'),
      graph ? (graph.depth ?? t('auUnreachable')) : '–',
      graph?.depth === null ? 'amber' : 'neutral',
      'links',
    ],
    [
      t('auAuthority'),
      graph?.authority == null ? '–' : authorityScore(graph.authority, locale),
      'neutral',
      'links',
    ],
  ]
  return (
    <div className="ax-figures ax-page-figures">
      {items.map(([label, value, tone, detail]) => (
        <Button key={label} variant="ghost" className={'ax-figure ' + tone} onClick={() => go(detail)}>
          <strong>{value}</strong>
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
  const clicks = report ? searchData.values(page.path).row?.clicks : undefined
  const insight = query.data?.page
  const facts = insight?.facts
  const origin = Rule.safeParse(search.rule).data
  const depth = search.auditMap === 'depth'
  const list: Search = depth
    ? { ansicht: 'links', report: auditId, auditMap: 'depth', filter: search.filter, page: search.page }
    : { ...search, report: auditId, url: undefined, auditDetail: undefined }
  const parent = origin
    ? {
        name: t(origin),
        to: { ansicht: 'findings' as const, report: auditId, rule: origin, cursor: search.cursor },
      }
    : depth
      ? { name: t('auDepth'), to: list }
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
  const address = site.origin ? site.origin + page.path : page.path
  const previous = query.data?.prior.find((item) => item.page)?.page
  const changes = insight && previous ? pageChanges(previous, insight).length : undefined
  const tech = facts?.technical
  const count = (value: number | undefined) =>
    value === undefined ? {} : { count: value.toLocaleString(locale) }
  return (
    <div className="stack ax-detail">
      <DetailHeading
        parent={parent}
        run={summary}
        title={<bdi>{facts?.title ?? page.path}</bdi>}
        info={
          <>
            <bdi>{address}</bdi> ·{' '}
            {t(
              auditSourceLabel(summary.source, site.origin, summary.publicHttps, summary.renderFallback),
            )}{' '}
            · {displayDate(summary.checkedAt, locale)}
          </>
        }
        actions={
          <>
            {site.origin && (
              <a className="btn plain" href={address} target="_blank" rel="noopener noreferrer">
                {t('axOpenUrl')}
              </a>
            )}
            <CopyForAgent url={address} page={insight} checkedAt={summary.checkedAt} />
            <Button icon="left" onClick={() => openSite(site, '/audit', list)}>
              {t(depth ? 'auBackDepth' : origin ? 'auBackAffected' : 'backUrls')}
            </Button>
          </>
        }
      />
      <PageStepper auditId={auditId} urlId={page.urlId} />
      <PageFigures page={page} insight={insight} go={go} />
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
      {detail === 'overview' &&
        (insight ? (
          <div className="ax-overview">
            <Panel className="ax-open" title={t('axOpenFindings')}>
              <SeverityColumn page={insight} go={() => go('findings')} />
            </Panel>
            <Panel title={t('axCheckStatus')}>
              <PageChecks data={query.data} page={insight} go={(id) => go(id ?? 'overview')} />
            </Panel>
          </div>
        ) : (
          missing
        ))}
      {detail === 'overview' && report && clicks !== undefined && (
        <p className="sub">
          <strong>
            {t('auSearchClicks')} · {clicks.toLocaleString(locale)}
          </strong>{' '}
          {t('auClickScope', { range: range(t, locale, measuredWindow(report.current)) })}
        </p>
      )}
      {detail === 'overview' &&
        current &&
        site.modules?.includes('googleSearch') &&
        site.indicators?.search?.management?.permitted === true && (
          <InspectionForPage path={page.path} />
        )}
      {detail === 'findings' &&
        (page.findings.length ? (
          <FindingCards issues={page.findings} auditId={auditId} version={run.ruleVersion} />
        ) : (
          <Panel>
            <p className="ax-empty">
              <Badge tone="teal">{t('axCheckOk')}</Badge> {t('auUrlNone')}
            </p>
          </Panel>
        ))}
      {detail === 'links' && (
        <>
          <FocusLists auditId={auditId} urlId={page.urlId} />
          {query.data ? (
            <>
              <ClickPath data={query.data} partial={summary.coverage === 'partial'} />
              {needsSources(query.data.page) && (
                <SourceOpportunities
                  key={auditId + '/' + page.urlId}
                  page={query.data.page}
                  summary={summary}
                />
              )}
            </>
          ) : (
            missing
          )}
        </>
      )}
      {detail === 'performance' && (
        <>
          {current && site.modules?.includes('monitoring') && <PageMeasurements path={page.path} />}
          {facts ? <Resources facts={facts} /> : missing}
        </>
      )}
      {detail === 'structure' && (facts ? <MarkupExplanation facts={facts.structured} /> : missing)}
      {detail === 'history' && (query.data ? <EarlierPages data={query.data} /> : missing)}
      {detail === 'content' &&
        (facts ? (
          <div className="audit-two">
            <Indexing auditId={auditId} facts={facts} version={run.ruleVersion} />
            <Languages facts={facts} />
            <Metadata facts={facts} />
            <ContentEvidence facts={facts} />
          </div>
        ) : (
          missing
        ))}
    </div>
  )
}
