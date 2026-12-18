import { searchSnapshot } from './source-measurement.ts'
import { Fragment, useRef, useState } from 'react'
import { InspectionList, inspectionSource } from './google-index-history.tsx'
import { useSource } from './overview-sources.ts'
import { useInspectionDraft } from './search-audit-inspection.ts'
import type { Inspection, InspectionResult, SitemapResult } from '@crawlfoundry/contracts/google'
import type { Connection, SourceState } from '@crawlfoundry/contracts/sources'
import type { Sitemap } from '@crawlfoundry/contracts/monitoring'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Loading,
  Notice,
  Pager,
  Panel,
  TextArea,
  UrlLink,
  type Column,
  type Tone,
} from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { pagerText } from './overview-pager.ts'
import {
  inspectionLabel,
  inspectionHint,
  inspectionRequest,
  sitemapStatus,
} from './google-index-data.ts'
import { SourceError } from './source-info.tsx'

function Addresses({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <ul className="gi-links">
          {items.map((url, i) => (
            <li key={i}>
              <bdi>{url}</bdi>
            </li>
          ))}
        </ul>
      </dd>
    </>
  )
}

function InspectionRow({ row }: { row: Inspection }) {
  const { t, locale } = usePage()
  const missing = t('giUnavailable')
  const description = (code: string | null) => t(inspectionLabel(code))
  const hint = inspectionHint(row)
  const [open, show] = useState(false)
  const tone =
    row.verdict === 'PASS'
      ? 'teal'
      : row.verdict === 'FAIL'
        ? 'red'
        : row.verdict === 'PARTIAL' || row.verdict === 'NEUTRAL'
          ? 'amber'
          : 'neutral'
  const facts = (
    <div className="stack">
      <div className="feature-row split">
        <bdi className="url-path">{row.url}</bdi>
        <Badge tone={tone}>{description(row.verdict)}</Badge>
      </div>
      <dl className="facts">
        <dt>{t('giCrawled')}</dt>
        <dd>{row.crawledAt ? displayDate(row.crawledAt, locale) : missing}</dd>
        <dt>robots.txt</dt>
        <dd>{description(row.robots)}</dd>
        <dt>{t('giIndexing')}</dt>
        <dd>{description(row.indexing)}</dd>
        <dt>{t('giFetch')}</dt>
        <dd>{description(row.fetch)}</dd>
        <dt>{t('giDeclared')}</dt>
        <dd>
          <bdi>{row.userCanonical ?? missing}</bdi>
        </dd>
        <dt>{t('giChosen')}</dt>
        <dd>
          <bdi>{row.googleCanonical ?? missing}</bdi>
        </dd>
        {row.richResults && (
          <>
            <dt>{t('giRich')}</dt>
            <dd>{description(row.richResults)}</dd>
          </>
        )}
        {row.richIssues?.map((issue, i) => (
          <Fragment key={i}>
            <dt>
              <bdi>{issue.category}</bdi>
              {issue.item && (
                <>
                  {' '}
                  · <bdi>{issue.item}</bdi>
                </>
              )}
            </dt>
            <dd>
              <Badge tone={issue.severity === 'ERROR' ? 'red' : 'amber'}>
                {t(issue.severity === 'ERROR' ? 'giRichError' : 'giRichWarning')}
              </Badge>{' '}
              <bdi>{issue.message}</bdi>
            </dd>
          </Fragment>
        ))}
        {row.amp && (
          <>
            <dt>AMP</dt>
            <dd>{description(row.amp)}</dd>
          </>
        )}
        <Addresses label={t('giKnown')} items={row.sitemaps} />
        <Addresses label={t('giReferring')} items={row.referring} />
      </dl>
      {hint && <div className="data-summary">{t(hint)}</div>}
    </div>
  )
  // The verdict stays on the page. The full reading opens in place.
  return (
    <div className="gi-check feature-row split">
      <span className="stack compact">
        <bdi>{row.url}</bdi>
        {row.coverage && <span className="sub">{row.coverage}</span>}
      </span>
      <span className="feature-row">
        <Badge tone={tone}>{description(row.verdict)}</Badge>
        <Button
          className="gp-open"
          icon="expand"
          variant="ghost"
          title={t('mvOpenDetail')}
          aria-label={row.url}
          onClick={() => show(true)}
        />
      </span>
      {open && (
        <Dialog dismissible title={t('giCheckTitle')} close={() => show(false)} closeLabel={t('close')}>
          {facts}
        </Dialog>
      )}
    </div>
  )
}

type Response = { paths: string[]; result: InspectionResult }
function Results({ paths, result }: Response) {
  const { t, locale } = usePage()
  if (!result.ok && result.issue !== 'empty') return <SourceError issue={result.issue} />
  return (
    <>
      {result.ok && (
        <div role="status" className="data-summary sub">
          {t('giAt', { date: displayDate(result.at, locale) })}
        </div>
      )}
      {paths.map((path) => {
        const row = result.ok && result.items.find((item) => item.url === path)
        return row ? (
          <InspectionRow key={path} row={row} />
        ) : (
          <Notice key={path} title={t('giMissing')} description={<bdi>{path}</bdi>} icon="search" />
        )
      })}
    </>
  )
}

function Inspector({
  source,
  initial,
  compact,
}: {
  source: Connection | undefined
  initial?: string | undefined
  // The overview shows the form as one dense card beside the sitemaps.
  compact: boolean
}) {
  const { t, locale, site, client } = usePage()
  const ref = useRef<HTMLFormElement>(null)
  const [draft, set] = useState<{ id: string; text: string }>()
  const [saveFor, remember] = useState<string>()
  const [invalid, warn] = useState(false)
  const [response, show] = useState<Response & { id: string }>()
  const { run, pending, problem, clear } = useCommand()
  if (!source) return null
  const text =
    draft?.id === source.id
      ? draft.text
      : initial && inspectionRequest(initial, site.domain, source, locale)
        ? initial
        : ''
  const setText = (value: string) => set({ id: source.id, text: value })
  const store = saveFor === source.id
  return (
    <>
      <Panel
        title={t('giTitle')}
        className={compact ? 'mv-card' : ''}
        tools={
          compact && (
            <span
              className="gi-property"
              title={t('giIntro', { domain: site.domain }) + '\n' + t('giScope')}
            >
              <Badge icon="help">
                <bdi>{source.target}</bdi>
              </Badge>
            </span>
          )
        }
      >
        <form
          ref={ref}
          className={'feature-pad gi-form' + (compact ? ' compact' : '')}
          onSubmit={(event) => {
            event.preventDefault()
            if (pending) return
            const input = inspectionRequest(text, site.domain, source, locale)
            warn(!input)
            show(undefined)
            if (input)
              run(
                () => client.googleInspect(store ? { ...input, remember: true } : input),
                (result) => show({ id: source.id, paths: input.paths, result }),
              )
          }}
        >
          {!compact && (
            <div className="stack compact">
              <p>{t('giIntro', { domain: site.domain })}</p>
              <p className="sub">{t('giScope')}</p>
              <div className="feature-row">
                <span className="sub">{t('giProperty')}</span>
                <bdi>{source.target}</bdi>
              </div>
            </div>
          )}
          <div className="stack compact">
            <TextArea
              required
              rows={compact ? 2 : 3}
              disabled={pending}
              label={t('giAddresses')}
              maxLength={4096}
              value={text}
              change={(value) => {
                warn(false)
                clear()
                show(undefined)
                setText(value)
              }}
            />
            <Check
              checked={store}
              disabled={pending}
              label={t('giRemember')}
              change={(value) => {
                clear()
                remember(value ? source.id : undefined)
              }}
            />
            {store && !compact && <p className="sub">{t('giRetention')}</p>}
            <div className="feature-row">
              <Button
                type="submit"
                icon={pending ? 'loading' : 'search'}
                disabled={pending || !text.trim()}
              >
                {t('giInspect')}
              </Button>
            </div>
          </div>
        </form>
        {pending && <Loading label={t('giBusy')} />}
        {problem}
        {invalid && <Notice alert tone="amber" icon="warning" title={t('giInvalid')} />}
        {response?.id === source.id && <Results {...response} />}
      </Panel>
      <InspectionList
        source={source}
        quiet={compact}
        choose={(url) => {
          setText(url)
          warn(false)
          clear()
          show(undefined)
          requestAnimationFrame(() => ref.current?.querySelector('textarea')?.focus())
        }}
      />
    </>
  )
}

const tones: Record<ReturnType<typeof sitemapStatus>, Tone> = {
  giErrors: 'red',
  giPending: 'blue',
  giWarnings: 'amber',
  giProcessed: 'neutral',
  giUnavailable: 'neutral',
}

function Sitemaps({
  stored,
  source,
  permitted,
  compact,
}: {
  stored: Sitemap[] | null | undefined
  source: Connection
  permitted: boolean
  compact: boolean
}) {
  const { t, locale, client } = usePage()
  const { pending, run, problem } = useCommand()
  const [fresh, update] = useState<SitemapResult>()
  const [filter, search] = useState('')
  const [selected, select] = useState<Sitemap>()
  const [paging, turn] = useState({ page: 1, pageSize: 10 })
  const first = () => turn((now) => ({ ...now, page: 1 }))
  const rows = fresh?.result.ok ? fresh.result.items : stored
  const actions = (
    <div className="feature-row">
      {fresh?.result.ok && (
        <span className="sub">{t('dbData', { date: displayDate(fresh.at, locale) })}</span>
      )}
      {permitted && (
        <Button
          icon={pending ? 'loading' : 'refresh'}
          disabled={pending}
          onClick={() =>
            run(
              () => client.googleSitemaps({ source: source.id }),
              (value) => {
                update(value)
                select(undefined)
                if (value.result.ok) {
                  search('')
                  first()
                }
              },
            )
          }
        >
          {t('giFetchMaps')}
        </Button>
      )}
      <a
        className="btn link"
        rel="noopener noreferrer"
        target="_blank"
        href={
          'https://search.google.com/search-console/sitemaps?resource_id=' +
          encodeURIComponent(source.target)
        }
      >
        {t('giOpenMaps')}
      </a>
    </div>
  )
  const failure = (
    <>
      {problem}
      {fresh && !fresh.result.ok && <SourceError issue={fresh.result.issue} stale={!!stored} />}
    </>
  )
  if (!rows?.length)
    return (
      <Panel title={t('giMaps')} className={compact ? 'mv-card' : ''} tools={actions}>
        {failure}
        <div className={compact ? 'mv-empty sub' : 'feature-pad sub'}>
          {t(rows ? 'giMapsEmpty' : 'giMapsMissing')}
        </div>
      </Panel>
    )
  const visible = rows.filter((row) => row.path.toLowerCase().includes(filter.trim().toLowerCase()))
  const page = Math.min(paging.page, Math.max(1, Math.ceil(visible.length / paging.pageSize)))
  const number = (n: number | null) => (n === null ? t('giUnavailable') : n.toLocaleString(locale))
  const date = (at: number | null) => (at ? displayDate(at, locale) : t('giUnavailable'))
  const values: Column<Sitemap>[] = [
    {
      id: 'pages',
      title: compact ? t('mvMapPages') : t('giPages'),
      numeric: true,
      display: (r) => number(r.pages),
    },
    { id: 'errors', title: t('giErrors'), numeric: true, display: (r) => number(r.errors) },
    { id: 'warnings', title: t('giWarnings'), numeric: true, display: (r) => number(r.warnings) },
    { id: 'downloaded', title: t('giDownloaded'), numeric: true, display: (r) => date(r.downloadedAt) },
  ]
  return (
    <Panel
      title={<span title={t('giMapsHelp')}>{t('giMaps')}</span>}
      className={'gi-maps' + (compact ? ' mv-card' : '')}
      tools={
        <div className="feature-row">
          {rows.length > 1 && (
            <Field
              label={t('giFind')}
              value={filter}
              change={(text) => {
                search(text)
                first()
              }}
            />
          )}
          {actions}
        </div>
      }
    >
      {failure}
      <DataTable
        caption={t('giMaps')}
        rows={visible.slice((page - 1) * paging.pageSize, page * paging.pageSize)}
        identify={(row) => row.path}
        columns={[
          {
            id: 'url',
            title: t('giMap'),
            mobile: true,
            display: (row) => (
              <span className="gp-address">
                <UrlLink url={row.path} />
                <Button
                  className="gp-open"
                  icon="expand"
                  variant="ghost"
                  aria-label={row.path}
                  onClick={() => select(row)}
                />
              </span>
            ),
          },
          {
            id: 'status',
            title: t('status'),
            mobile: true,
            display: (row) => {
              const state = sitemapStatus(row)
              return <Badge tone={tones[state]}>{t(state)}</Badge>
            },
          },
          ...(compact ? values.slice(0, 3) : values),
        ]}
        empty={
          <Notice
            title={t('docEmptyFilter')}
            icon="search"
            action={<Button onClick={() => search('')}>{t('docClear')}</Button>}
          />
        }
      />
      {visible.length > 10 && (
        <Pager
          page={page}
          pageSize={paging.pageSize}
          total={visible.length}
          sizes={[10, 25, 50]}
          text={pagerText(t, locale)}
          change={turn}
        />
      )}
      {selected && (
        <Dialog title={t('giMap')} closeLabel={t('close')} close={() => select(undefined)}>
          <div className="stack">
            <strong className="data-heading">
              <bdi>{selected.path}</bdi>
            </strong>
            <dl className="facts">
              <dt>{t('giSubmitted')}</dt>
              <dd>{date(selected.submittedAt)}</dd>
              <dt>{t('giProcessing')}</dt>
              <dd>{t(selected.pending === null ? 'giUnavailable' : selected.pending ? 'yes' : 'no')}</dd>
              {values.flatMap((col) => [
                <dt key={col.id}>{col.title}</dt>,
                <dd key={col.id + '-v'}>{col.display(selected)}</dd>,
              ])}
            </dl>
          </div>
        </Dialog>
      )}
    </Panel>
  )
}

export function GoogleIndex({
  state,
  initial,
  compact = false,
}: {
  state: SourceState | undefined
  initial?: string | undefined
  compact?: boolean
}) {
  const { site } = usePage()
  const source =
    state?.workspaceId === site.workspaceId &&
    state.feature === 'googleSearch' &&
    state.source?.provider === 'gsc'
      ? state.source
      : null
  const permitted = source ? inspectionSource(state) : undefined
  const report = searchSnapshot(state, site.workspaceId)
  const maps = source && (report || permitted) && (
    <Sitemaps
      key={[source.id, source.fetchedAt, !!permitted, site.accessRevision].join('/')}
      source={source}
      permitted={!!permitted}
      stored={report?.sitemaps}
      compact={compact}
    />
  )
  if (!permitted && !maps) return null
  return (
    <div className={compact ? 'mv-grid gi-grid' : 'stack'}>
      <Inspector source={permitted} initial={initial} compact={compact} />
      {maps}
    </div>
  )
}
export function AuditGoogleIndex() {
  const { t } = usePage()
  const query = useSource('googleSearch')
  const draft = useInspectionDraft()
  return (
    <>
      {query.isError && (
        <Notice
          tone="amber"
          icon="warning"
          title={t('scFailed')}
          action={
            <Button
              onClick={() => {
                query.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      )}
      {query.isPending && <Loading label={t('loading')} />}
      {query.data && !inspectionSource(query.data) && (
        <Notice tone="amber" icon="warning" title={t('giPickAccess')} />
      )}
      <GoogleIndex state={query.data} initial={draft.initial(inspectionSource(query.data))} />
    </>
  )
}
