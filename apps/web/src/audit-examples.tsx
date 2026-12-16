import { useState } from 'react'
import { Badge, Button, Check, DataTable, Notice, Panel, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { AuditFacts, InventoryLens } from './audit-pages.tsx'
import { AuditUnavailable, useAuditSearch } from './audit-state.tsx'
import { sampleRows, sampleIssues, type SamplePage } from './audit-sample.ts'
import { UrlScreen } from './audit-detail-layout.tsx'
import { exportAuditCsv, SampleIssueDetails, UrlIssues } from './audit-issues.tsx'

const filters = [
  { id: '', label: 'auAll', count: 1284, check: () => true },
  { id: 'noindex', label: 'auNoIndex', count: 61, check: (row: SamplePage) => !row.indexable },
  { id: 'failed', label: 'auFailed', count: 13, check: (row: SamplePage) => row.status >= 400 },
  {
    id: 'noMeta',
    label: 'auNoMeta',
    count: 12,
    check: (row: SamplePage) => !row.meta && row.status < 400,
  },
  { id: 'slow', label: 'auSlow', count: 31, check: (row: SamplePage) => row.lcp > 4 },
] as const
export function SampleInventory({ mode = 'pages' }: { mode?: 'pages' | 'performance' | 'links' }) {
  const { t, search, locale } = usePage()
  const update = useAuditSearch()
  const [selected, setSelected] = useState<string[]>([])
  const detail = sampleRows.find((page) => page.id === search.auditExample)
  const issue = sampleIssues.find((item) => item.key === search.filter)
  const filter = filters.find((f) => f.id === (search.filter ?? '')) ?? filters[0]
  if (search.auditExample !== undefined)
    return detail ? <SampleDetail row={detail} /> : <AuditUnavailable />
  const rows = sampleRows.filter((page) => (issue ? issue.urls.includes(page.id) : filter.check(page)))
  const sampleLens =
    search.auditLens === 'content' || search.auditLens === 'links' ? search.auditLens : 'index'
  const lens = mode === 'pages' ? sampleLens : mode
  const count = issue?.count ?? filter.count
  const chosen = rows.filter((r) => selected.includes(r.id))
  const number = (n: number, digits = 0) =>
    n.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const mark = (ok: boolean) => (
    <span className="audit-mark">
      <span className={'audit-dot ' + (ok ? 'teal' : 'red')} />
      {t(ok ? 'yes' : 'no')}
    </span>
  )
  const path = (row: SamplePage) => (
    <div className="audit-issue-link">
      <Check
        hiddenLabel
        label={t('auSelect') + ' · ' + row.path}
        checked={selected.includes(row.id)}
        change={(checked) =>
          setSelected(checked ? [...selected, row.id] : selected.filter((id) => id !== row.id))
        }
      />
      <Button
        variant="link"
        className="audit-url"
        aria-label={t('inspectPage') + ' · ' + row.path}
        onClick={() => update({ auditExample: row.id })}
      >
        <bdi>{row.path}</bdi>
      </Button>
    </div>
  )
  const columns: Column<SamplePage>[] = [
    { id: 'path', title: 'URL', mobile: true, sort: (row) => row.path, display: path },
  ]
  const depth: Column<SamplePage> = {
    id: 'depth',
    title: t('auDepth'),
    numeric: true,
    sort: (row) => row.depth,
    display: (row) => row.depth,
  }
  if (lens === 'content') {
    columns.push(
      {
        id: 'meta',
        title: t('auMetaShort'),
        mobile: true,
        numeric: true,
        sort: (r) => r.meta,
        display: (r) => r.meta || <Badge tone="amber">{t('auMissingSmall')}</Badge>,
      },
      {
        id: 'words',
        title: t('auWords'),
        numeric: true,
        sort: (r) => r.words,
        display: (r) => number(r.words),
      },
      {
        id: 'title',
        title: t('auTitle'),
        sort: (r) => r.title,
        display: (r) => (
          <span className="audit-clip" title={r.title}>
            {r.title}
          </span>
        ),
      },
      { id: 'h1', title: 'H1', numeric: true, mobile: true, sort: (r) => r.h1, display: (r) => r.h1 },
      {
        id: 'duplicate',
        title: t('auDuplicate'),
        sort: (r) => r.duplicate,
        display: (r) => t(r.duplicate ? 'yes' : 'no'),
      },
    )
  } else if (lens === 'links') {
    columns.push(
      {
        id: 'in',
        title: t('auIncoming'),
        mobile: true,
        numeric: true,
        sort: (r) => r.incoming,
        display: (r) => number(r.incoming),
      },
      {
        id: 'broken',
        title: t('auBroken'),
        mobile: true,
        numeric: true,
        sort: (r) => r.broken,
        display: (r) => (r.broken ? <Badge tone="red">{r.broken}</Badge> : 0),
      },
      {
        id: 'out',
        title: t('auOutgoing'),
        numeric: true,
        sort: (r) => r.outgoing,
        display: (r) => number(r.outgoing),
      },
      {
        id: 'ext',
        title: t('auExternal'),
        numeric: true,
        sort: (r) => r.external,
        display: (r) => number(r.external),
      },
      depth,
    )
  } else if (lens === 'performance') {
    columns.push(
      {
        id: 'lcp',
        title: 'LCP',
        mobile: true,
        numeric: true,
        sort: (r) => r.lcp,
        display: (r) =>
          r.lcp ? <span className={r.lcp > 4 ? 'audit-slow' : ''}>{number(r.lcp, 1)} s</span> : '–',
      },
      {
        id: 'inp',
        title: 'INP',
        mobile: true,
        numeric: true,
        sort: (r) => r.inp,
        display: (r) => (r.inp ? r.inp + ' ms' : '–'),
      },
      {
        id: 'cls',
        title: 'CLS',
        numeric: true,
        sort: (r) => r.cls,
        display: (r) => (r.lcp ? number(r.cls, 2) : '–'),
      },
      {
        id: 'kb',
        title: t('auSize'),
        numeric: true,
        sort: (r) => r.kb,
        display: (r) => (r.kb ? number(r.kb) + ' kB' : '–'),
      },
      {
        id: 'ttfb',
        title: t('auResponse'),
        numeric: true,
        sort: (r) => r.ttfb,
        display: (r) => number(r.ttfb) + ' ms',
      },
    )
  } else {
    columns.push(
      {
        id: 'status',
        title: t('status'),
        mobile: true,
        numeric: true,
        sort: (r) => r.status,
        display: (r) => (r.status >= 400 ? <Badge tone="red">{r.status}</Badge> : r.status),
      },
      {
        id: 'index',
        title: t('auIndexable'),
        sort: (r) => r.indexable,
        display: (r) => mark(!!r.indexable),
      },
      {
        id: 'canon',
        title: t('auCanonical'),
        sort: (r) => r.canonical,
        display: (r) =>
          r.canonical === 'selbst' ? (
            <span className="sub">{t('auSelf')}</span>
          ) : r.canonical === 'fehlt' ? (
            <span className="audit-slow">{t('auMissingSmall')}</span>
          ) : (
            r.canonical
          ),
      },
      { id: 'robots', title: t('auRobots'), sort: (r) => r.robots, display: (r) => r.robots },
      {
        id: 'map',
        title: t('auSitemap'),
        sort: (r) => r.sitemap,
        display: (r) => t(r.sitemap ? 'yes' : 'no'),
      },
      depth,
    )
  }
  function download() {
    exportAuditCsv('alpenrad-example-' + lens, [
      [
        'URL',
        t('status'),
        t('auTitle'),
        t('auMetaShort'),
        'H1',
        t('auDepth'),
        t('incoming'),
        t('outgoing'),
        'LCP (s)',
        'INP (ms)',
        'CLS',
      ],
      ...chosen.map((row) => [
        row.path,
        row.status,
        row.title,
        row.meta,
        row.h1,
        row.depth,
        row.incoming,
        row.outgoing,
        row.lcp || null,
        row.inp || null,
        row.lcp ? row.cls : null,
      ]),
    ])
  }
  return (
    <Panel className={'audit-table audit-sample-pages lens-' + lens}>
      <div className="toolbar audit-controls">
        {mode === 'pages' ? (
          <InventoryLens lens={sampleLens} sample />
        ) : (
          <h2>{t(mode === 'links' ? 'auGraph' : 'auPerformanceMetrics')}</h2>
        )}
      </div>
      {mode === 'links' && <p className="audit-foot sub">{t('auSampleLinkNote')}</p>}
      <div className="toolbar audit-chips" role="group" aria-label={t('auFilter')}>
        {issue && (
          <Button variant="ghost" icon="close" active onClick={() => update({ filter: undefined })}>
            {t(issue.title)}
          </Button>
        )}
        {filters
          .filter(
            (f) => !f.id || mode === 'pages' || (mode === 'links' ? f.id === 'failed' : f.id === 'slow'),
          )
          .map((f) => (
            <Button
              variant="ghost"
              key={f.id}
              active={filter === f && !issue}
              aria-pressed={filter === f && !issue}
              onClick={() => {
                setSelected([])
                update({ filter: f.id || undefined })
              }}
            >
              {t(f.label)} <span>{number(f.count)}</span>
            </Button>
          ))}
      </div>
      <DataTable
        key={lens}
        caption={t('auditPages')}
        columns={columns}
        identify={(row) => row.id}
        rows={rows}
        empty={<Notice title={t('noHits')} />}
      />
      {chosen.length > 0 && (
        <div className="toolbar audit-selection">
          <span role="status">{t('auSelected', { count: chosen.length })}</span>
          <Button variant="ghost" onClick={() => setSelected([])}>
            {t('auClearSelection')}
          </Button>
          <Button icon="download" onClick={download}>
            {t('auExportSelection')}
          </Button>
        </div>
      )}
      <p className="audit-foot sub">
        {t('auSamplePageCount', { shown: rows.length, total: count })}
        {lens === 'content' && ' · ' + t('auSampleMetaNote')}
      </p>
    </Panel>
  )
}

function SampleDetail({ row }: { row: SamplePage }) {
  const { t, locale, search } = usePage()
  const issues = sampleIssues.filter((item) => item.urls.includes(row.id))
  const status =
    row.status >= 400
      ? 'auStatusServer'
      : !row.indexable
        ? 'auNoIndexNote'
        : issues.length
          ? 'auInReview'
          : 'auNoFindingHere'
  const source = issues.find((item) => item.key === search.filter)
  const detail = search.auditDetail ?? 'overview'
  const first = issues[0]
  const rating =
    row.performance >= 90 ? 'auUrlScoreGood' : row.performance >= 50 ? 'auUrlScoreOk' : 'auUrlScoreLow'
  const list = { ...search, auditDetail: undefined, auditExample: undefined }
  const label =
    search.ansicht === 'links'
      ? 'auLinks'
      : search.ansicht === 'leistung'
        ? 'auPerformance'
        : 'auditPages'
  const metadata = (
    <Panel title={t('auEvidence')}>
      <AuditFacts
        items={[
          [t('auTitle'), row.title],
          [t('auMeta'), row.meta ? t('auCharacters', { count: row.meta }) : t('auMissing')],
          ['H1', row.h1],
          [
            t('auCanonical'),
            row.canonical === 'selbst'
              ? t('auSelf')
              : row.canonical === 'fehlt'
                ? t('auMissing')
                : row.canonical,
          ],
          [t('auRobots'), row.robots],
        ]}
      />
    </Panel>
  )
  const date = (day: number) =>
    new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(Date.UTC(2026, 10, day))
  return (
    <UrlScreen
      path={row.path}
      parent={
        source
          ? { name: t(source.title), to: { ansicht: 'findings', auditExample: source.key } }
          : { name: t(label), to: list }
      }
      back={{ name: t('backUrls'), to: list }}
      tone={row.status >= 400 ? 'red' : !row.indexable || issues.length ? 'amber' : 'teal'}
      status={t(status)}
      count={issues.length}
      note={
        first
          ? t('auUrlIssueCount', { count: issues.length }) +
            '. ' +
            t('auFirstCheck', { issue: t(first.title) })
          : t('auSampleDateLong')
      }
      metrics={[
        [t('status'), row.status],
        [t('auIndexable'), t(row.indexable ? 'yes' : 'no')],
        [t('auPerformance'), row.performance ? row.performance + ' ' + t(rating) : null, 'performance'],
        [t('findings'), issues.length, 'findings'],
        [t('auClicks'), row.clicks.toLocaleString(locale)],
        [t('auDepth'), row.depth, 'links'],
      ]}
    >
      {detail === 'overview' && (
        <div className="audit-two">
          <UrlIssues rows={issues} />
          {metadata}
        </div>
      )}
      {detail === 'findings' && <UrlIssues rows={issues} />}
      {detail === 'links' && (
        <Panel title={t('auGraph')}>
          <AuditFacts
            items={[
              [t('incoming'), row.incoming],
              [t('outgoing'), row.outgoing],
              [t('auBroken'), row.broken],
              [t('auExternal'), row.external],
              [t('auDepth'), row.depth],
            ]}
          />
        </Panel>
      )}
      {detail === 'performance' && (
        <Panel title={t('auPerformance')}>
          <AuditFacts
            items={[
              [t('auUrlSampleScore'), row.performance ? row.performance + '/100 · ' + t(rating) : '–'],
              ['LCP', row.lcp ? row.lcp.toLocaleString(locale) + ' s' : '–'],
              ['INP', row.inp ? row.inp + ' ms' : '–'],
              ['CLS', row.lcp ? row.cls.toLocaleString(locale) : '–'],
              [t('auSize'), row.kb ? row.kb + ' kB' : '–'],
              [t('auResponse'), row.ttfb + ' ms'],
            ]}
          />
          {row.performance > 0 && <p className="audit-foot sub">{t('auUrlPerformanceNote')}</p>}
        </Panel>
      )}
      {detail === 'content' && (
        <div className="audit-two">
          {metadata}
          <Panel title={t('auContent')}>
            <AuditFacts
              items={[
                [t('auWords'), row.words],
                [t('auDuplicate'), t(row.duplicate ? 'yes' : 'no')],
                [t('auSitemap'), t(row.sitemap ? 'yes' : 'no')],
                [t('auClicks'), row.clicks.toLocaleString(locale)],
              ]}
            />
          </Panel>
        </div>
      )}
      {detail === 'structure' &&
        (issues.some((item) => item.key === 'Product') ? (
          <UrlIssues rows={issues.filter((item) => item.kind === 'auStructured')} />
        ) : (
          <Panel title={t('auStructured')}>
            <p className="audit-foot sub">{t('auUrlSampleIncomplete')}</p>
          </Panel>
        ))}
      {detail === 'history' && (
        <Panel title={t('auSampleHistory')}>
          {row.id === '2' ? (
            <AuditFacts
              items={[
                [t('auSampleDateLong'), t('auExampleMetaFirst')],
                [date(29), t('auUrlSamplePrior')],
                [date(22), t('auExampleNoted')],
              ]}
            />
          ) : (
            <p className="audit-foot sub">{t('auUrlSampleIncomplete')}</p>
          )}
        </Panel>
      )}
    </UrlScreen>
  )
}

export function SampleStructure() {
  const { t } = usePage()
  return (
    <>
      <Panel title={t('auStructured')}>
        <p className="audit-foot">{t('auSampleProductInfo')}</p>
      </Panel>
      <SampleIssueDetails issue={sampleIssues.find((row) => row.key === 'Product')} standalone />
    </>
  )
}
