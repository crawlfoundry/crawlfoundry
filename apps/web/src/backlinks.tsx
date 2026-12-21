import { useState } from 'react'
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  GhostKpis,
  GhostTable,
  PageHeader,
  Notice,
  Panel,
  Select,
  Tabs,
} from '@crawlfoundry/ui'
import {
  sameMarket,
  sameSnapshotScope,
  type LinkList,
  type MarketLinks,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import { Market } from '@crawlfoundry/contracts/keywords'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage, useSessionPage } from './context.ts'
import { MarketFields } from './keyword-dialogs.tsx'
import { regionParams } from './keyword-region.ts'
import { candidate } from './domains-data.ts'
import { useSiteOptions } from './site-options.ts'
import { MarketPicker, useGlobalLink, type Catalog } from './market-picker.tsx'
import { marketSourceLabel } from './backlinks-market.tsx'
import { marketLabel } from './backlinks-proof.tsx'
import { Library, RemoveDocument, useDocument, useDocuments } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { compareLinks } from './backlinks-analysis.ts'
import {
  belongsTo,
  linkContext,
  linkTarget,
  targetName,
  scopesFor,
  reportStart,
  type LinkInventory,
  type LinkScope,
  type LinkTarget,
} from './backlinks-data.ts'
import { BacklinkReport, ChangedLinks } from './backlinks-report.tsx'
import { auditSource, linkAudit } from './backlinks-audit.ts'
import { useObservedPages } from './content-source.tsx'
import { useLatestBacklinks } from './backlinks-source.ts'
import { BacklinksSearchGap } from './backlinks-search-gap.tsx'
import { BacklinkSituation } from './backlinks-situation.tsx'
import { BacklinkEntry } from './backlinks-entry.tsx'

const scopeLabels = {
  domain: 'blDomainScope',
  host: 'blHostScope',
  directory: 'blDirectoryScope',
  page: 'blPageScope',
} as const

function Command({
  value,
  change,
  submit,
  hint,
  initial,
}: {
  value: string
  change: (text: string) => void
  submit: (target: LinkTarget) => void
  hint: string
  initial?: LinkScope | undefined
}) {
  const { t } = useSessionPage()
  const [invalid, warn] = useState<string>()
  const [scope, setScope] = useState(initial)
  const scopes = scopesFor(linkTarget(value)?.path ?? '')
  const active = scope && scopes.includes(scope) ? scope : (scopes[0] ?? 'domain')
  return (
    <div className="stack compact bl-search">
      <Panel className="query-box">
        <form
          className="bl-query"
          onSubmit={(event) => {
            event.preventDefault()
            const target = linkTarget(value, active)
            warn(target ? undefined : value)
            if (target) submit(target)
          }}
        >
          <Field
            label={t('blInput')}
            value={value}
            maxLength={1024}
            autoComplete="off"
            change={(text) => {
              change(text)
              warn(undefined)
              if (!text.trim()) setScope(undefined)
            }}
          />
          <div className="bl-controls">
            {/* The hint and a typing error live in the card, beside the controls. */}
            {invalid === value ? (
              <p role="alert" className="feature-error bl-hint">
                {t('blInvalid')}
              </p>
            ) : (
              <p className="sub bl-hint">{hint}</p>
            )}
            <Select
              label={t('blScopeLabel')}
              value={active}
              options={scopes.map((value) => ({ value, label: t(scopeLabels[value]) }))}
              change={setScope}
            />
            {/* Primary once there is something to check, so an empty state keeps the one first step. */}
            <Button
              type="submit"
              {...(value.trim() ? { variant: 'primary' as const } : {})}
              disabled={!value.trim()}
            >
              {t('blSubmit')}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  )
}

// A tool lookup can open a site's own documents only after an explicit selection.
// No title or result is written into the chosen workspace.
function Sites({ target }: { target?: LinkTarget }) {
  const { t, data, openSite } = useSessionPage()
  const [chosen, select] = useState('')
  const sites = data.sites.filter(
    (s) => s.modules?.includes('backlinks') && (!target || belongsTo(target.host, s.domain)),
  )
  const selected = sites.find((s) => s.workspaceId === chosen)
  if (!sites.length) return null
  return (
    <Panel title={target ? t('blTarget', { target: targetName(target) }) : t('blRecorded')}>
      <div className="feature-pad stack compact">
        <div className="feature-row">
          <Select
            label={t('blChoose')}
            value={chosen}
            change={select}
            options={[
              { value: '', label: t('blChoose') },
              ...sites.map((s) => ({ value: s.workspaceId, label: s.organization + ' · ' + s.domain })),
            ]}
          />
          <Button
            icon="right"
            disabled={!selected}
            onClick={() => {
              if (selected)
                openSite(
                  selected,
                  '/backlinks',
                  // Saved data opens the website's own link list, not the entry.
                  target ? { url: targetName(target), linkScope: target.scope } : { ansicht: 'bestand' },
                )
            }}
          >
            {t('blOpen')}
          </Button>
        </div>
        {!target && <span className="sub">{t('blSavedOnly')}</span>}
      </div>
    </Panel>
  )
}

// No saved inventory: a lookup of saved snapshots and, for a website, the
// empty inventory with the backlink check as its first step.
function Preview({ global = false }: { global?: boolean }) {
  const { t, site, data, search, go, openSite } = useSessionPage()
  const requested = !global && search.url ? linkTarget(search.url, search.linkScope) : undefined
  const initial = requested && site && belongsTo(requested.host, site.domain) ? requested : undefined
  const [text, setText] = useState(initial ? targetName(initial) : '')
  const [other, show] = useState<LinkTarget | undefined>(initial)
  const matches =
    other &&
    data.sites.some(
      (s) =>
        s.modules?.includes('backlinks') &&
        belongsTo(other.host, s.domain) &&
        (global || s.workspaceId !== site?.workspaceId),
    )
  function fill(value: string) {
    setText(value)
    show(undefined)
  }
  function open(target: LinkTarget) {
    setText(targetName(target))
    if (
      !global &&
      site &&
      !belongsTo(target.host, site.domain) &&
      !data.sites.some((s) => s.modules?.includes('backlinks') && belongsTo(target.host, s.domain))
    ) {
      go('/backlinks', {
        site: site.workspaceId,
        ...linkContext(search),
        ansicht: 'links',
        term: target.host,
        url: targetName(target),
        linkScope: target.scope,
      })
      return
    }
    show(target)
  }
  return (
    <div className="stack">
      <Command value={text} change={fill} submit={open} initial={initial?.scope} hint={t('blLookup')} />
      {other ? (
        matches ? (
          <Sites target={other} />
        ) : (
          <Notice
            icon="search"
            title={t('blUnavailable', { target: targetName(other) })}
            description={t('blNoSaved')}
          />
        )
      ) : (
        !global &&
        site && (
          <EmptyState
            state="start"
            height={420}
            backdrop={
              <>
                <GhostKpis
                  labels={[t('esColLinks'), t('esColDomain'), t('esColAuthority'), t('esColAnchor')]}
                />
                <GhostTable
                  label={t('blSiteLinks')}
                  columns={[t('esColSource'), t('esColUrl'), t('esColAnchor'), t('esColAuthority')]}
                  rows={6}
                />
              </>
            }
            title={t('blEsTitle')}
            action={
              <Button variant="primary" icon="search" onClick={() => openSite(site, '/backlinks')}>
                {t('blEsCheck')}
              </Button>
            }
          />
        )
      )}
      {global && !other && <Sites />}
    </div>
  )
}

function Comparison({
  id,
  current,
  currentTitle,
  target,
  close,
}: {
  id: string
  current: LinkList
  currentTitle: string
  target: LinkTarget
  close: () => void
}) {
  const { t, site, search } = usePage()
  const previous = useDocument('links', id)
  return (
    <Panel
      title={t('blCompare')}
      className="feature-data table-panel"
      tools={
        <Button variant="ghost" icon="close" onClick={close}>
          {t('close')}
        </Button>
      }
    >
      <ResultPanel query={previous}>
        {(doc) => {
          if (
            doc.workspaceId !== site.workspaceId ||
            doc.body.kind !== 'links' ||
            doc.body.domain !== site.domain
          )
            return <Notice title={t('notAvailable')} />
          return (
            <ComparedInventory
              key={[doc.id, doc.version, search.zeit].join('/')}
              current={current}
              currentTitle={currentTitle}
              earlier={doc.body}
              target={target}
              title={doc.title}
            />
          )
        }}
      </ResultPanel>
    </Panel>
  )
}

function ComparedInventory({
  checks,
  current,
  currentTitle,
  earlier,
  target,
  title,
}: {
  current: LinkInventory
  checks?: Catalog['current']
  currentTitle: string
  earlier: LinkInventory
  target: LinkTarget
  title: string
}) {
  const { t, locale, search } = usePage()
  const [unit, choose] = useState<'pair' | 'domain'>('pair')
  const period = search.zeit ?? '30'
  const stats = compareLinks(current, earlier, target, period, reportStart(current, period), unit)
  if (!stats) return <Notice title={t(current.kind === 'links' ? 'blEarlier' : 'blNoComparison')} />
  const labels = { active: 'blActive', domains: 'blDomains', pages: 'blPages' } as const
  const rows = (['active', 'domains', 'pages'] as const).map((key) => ({
    label: t(labels[key]),
    before: stats.previous[key],
    after: stats.current[key],
  }))
  return (
    <>
      <DataTable
        caption={t('blCompare')}
        identify={(row) => row.label}
        rows={rows}
        empty={null}
        columns={[
          { id: 'metric', mobile: true, title: t('blInventory'), display: (row) => row.label },
          {
            id: 'previous',
            mobile: true,
            numeric: true,
            title: formatDay(earlier.date, locale),
            display: (row) => (!row.before && earlier.partial ? '–' : row.before.toLocaleString(locale)),
          },
          {
            id: 'current',
            mobile: true,
            numeric: true,
            title: formatDay(current.date, locale),
            display: (row) => (!row.after && current.partial ? '–' : row.after.toLocaleString(locale)),
          },
          {
            id: 'change',
            mobile: true,
            numeric: true,
            title: t('blDelta'),
            display: (row) =>
              stats.partial
                ? '–'
                : (row.after - row.before).toLocaleString(locale, { signDisplay: 'exceptZero' }),
          },
        ]}
      />
      <p className="sub feature-pad bl-meta">
        <strong>{title}</strong> · {t(stats.partial ? 'blPartialCompare' : 'blCompareNote')}
      </p>
      {stats.changes && (
        <>
          <Tabs<'pair' | 'domain'>
            label={t('blCompareBy')}
            selected={unit}
            items={[
              { id: 'pair', label: t('blPairs') },
              { id: 'domain', label: t('blCompareDomains') },
            ]}
            change={choose}
          />
          <ChangedLinks
            key={unit}
            unit={unit}
            earlier={{ list: earlier, title, checks }}
            current={{ list: current, title: currentTitle, checks }}
            changes={stats.changes}
          />
        </>
      )}
    </>
  )
}

function AuditedReport({
  source,
  list,
  title,
  target,
}: {
  source: NonNullable<ReturnType<typeof auditSource>>
  list: LinkList
  title: string
  target: LinkTarget
}) {
  const { search } = usePage()
  const { pages, status } = useObservedPages(source.summary)
  return (
    <BacklinkReport
      key={search.zeit ?? '30'}
      list={list}
      title={title}
      target={target}
      audit={pages && linkAudit(source, pages)}
      auditStatus={status}
    />
  )
}

function Snapshot({ doc, total }: { doc: Stored; total: number }) {
  const { t, site, search, go, openSite, locale } = usePage()
  const [history, showHistory] = useState<'open' | 'compare'>()
  const [comparison, compare] = useState<string>()
  const target = linkTarget(search.url ?? site.domain, search.linkScope)
  const [text, change] = useState(target ? targetName(target) : '')
  if (
    doc.kind !== 'links' ||
    doc.body.kind !== 'links' ||
    doc.workspaceId !== site.workspaceId ||
    doc.body.domain !== site.domain
  )
    return <Notice title={t('notAvailable')} />
  const list = doc.body
  const source = auditSource(site)
  const date = new Date(list.date).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  function load(value: LinkTarget) {
    go('/backlinks', {
      ...linkContext(search),
      site: site.workspaceId,
      ...(belongsTo(value.host, site.domain)
        ? { entry: doc.id }
        : { term: value.host, ansicht: 'links' }),
      url: targetName(value),
      linkScope: value.scope,
    })
  }
  return (
    <div className="stack">
      <Command value={text} change={change} submit={load} initial={target?.scope} hint={t('blScope')} />
      <div className="feature-row split">
        <strong>{doc.title}</strong>
        <div className="feature-row">
          {total > 1 && (
            <>
              <Button icon="history" onClick={() => showHistory('open')}>
                {t('blHistory')}
              </Button>
              {target && belongsTo(target.host, site.domain) && (
                <Button onClick={() => showHistory('compare')}>{t('blCompare')}</Button>
              )}
            </>
          )}
          <RemoveDocument record={doc} done={() => openSite(site, '/backlinks')} />
        </div>
      </div>
      {target && belongsTo(target.host, site.domain) ? (
        <>
          {comparison && (
            <Comparison
              id={comparison}
              current={list}
              currentTitle={doc.title}
              target={target}
              close={() => compare(undefined)}
            />
          )}
          {source ? (
            <AuditedReport list={list} title={doc.title} target={target} source={source} />
          ) : (
            <BacklinkReport key={search.zeit ?? '30'} list={list} title={doc.title} target={target} />
          )}
          <p className="page-stand">
            <span>{t('blDate', { date })}</span>
            {list.partial && (
              <span>
                <span className="state-text amber">{t('blPartial')}</span> · {t('blSubset')}
              </span>
            )}
          </p>
        </>
      ) : (
        <Notice
          icon="search"
          title={target ? t('blWrongScope', { domain: site.domain }) : t('blInvalid')}
          description={t('blEmptyScope')}
          action={
            <Button onClick={() => load({ host: site.domain, path: '' })}>
              {t('blReturn', { domain: site.domain })}
            </Button>
          }
        />
      )}
      {history && (
        <Dialog
          title={t(history === 'open' ? 'blHistory' : 'blCompare')}
          closeLabel={t('close')}
          close={() => showHistory(undefined)}
        >
          <Library
            kind="links"
            title={t(history === 'open' ? 'docChoose' : 'blChooseEarlier')}
            open={(id) => {
              showHistory(undefined)
              if (history === 'compare') return compare(id)
              openSite(site, '/backlinks', {
                ...linkContext(search),
                entry: id,
                url: target ? targetName(target) : undefined,
                linkScope: target?.scope,
              })
            }}
            empty={<Notice title={t('noHits')} />}
          />
        </Dialog>
      )}
    </div>
  )
}

function WebsiteLinks() {
  const { t, search, site } = usePage()
  const index = useDocuments('links')
  const id = search.entry
  const latest = useLatestBacklinks(id === undefined && !!index.data?.total, index.data)
  const selected = useDocument('links', id)
  return (
    <ResultPanel query={index}>
      {(records) =>
        records.workspaceId !== site.workspaceId ||
        records.items.some((r) => r.workspaceId !== site.workspaceId || r.kind !== 'links') ? (
          <Notice title={t('notAvailable')} />
        ) : id === undefined && !records.total ? (
          <Preview key={[search.url, search.linkScope].join('/')} />
        ) : (
          <ResultPanel<Stored | null> query={id === undefined ? latest : selected}>
            {(doc) =>
              doc ? (
                <Snapshot
                  key={[doc.id, doc.version, search.url, search.linkScope].join('/')}
                  doc={doc}
                  total={records.total}
                />
              ) : (
                <Notice title={t('notAvailable')} />
              )
            }
          </ResultPanel>
        )
      }
    </ResultPanel>
  )
}

function MarketResults({
  snapshot,
  previous,
  target,
  catalog,
}: {
  snapshot: MarketLinks
  previous: MarketLinks | null
  target: LinkTarget
  catalog: Catalog
}) {
  const { t, locale, site, search } = usePage()
  const source = marketSourceLabel(snapshot, t)
  const history = catalog.items
    .flatMap((item) =>
      item.workspaceId === site.workspaceId &&
      item.kind === 'marketLinks' &&
      item.snapshot &&
      sameSnapshotScope(item.snapshot, snapshot) &&
      item.id !== search.linkDoc
        ? [{ id: item.id, ...item.snapshot }]
        : [],
    )
    .sort((a, b) => b.date.localeCompare(a.date))
  return (
    <>
      {history.length > 0 && (
        <div className="stack compact bl-meta">
          <details>
            <summary>{t('blSeries')}</summary>
            <p className="sub">{t('blSeriesHint')}</p>
            <div className="feature-row">
              {history.map((item) => (
                <Button key={item.id} onClick={() => catalog.choose(item.id)}>
                  {formatDay(item.date, locale)}
                  {item.partial && ' · ' + t('blPartial')}
                  {item.total !== undefined &&
                    ' · ' +
                      (item.partial
                        ? t('blListTotal') + ' · ' + item.total.toLocaleString(locale)
                        : t('blRecords', { count: item.total }))}
                </Button>
              ))}
            </div>
          </details>
        </div>
      )}
      {previous && !snapshot.partial && !previous.partial && (
        <Panel title={t('blCompare')} className="feature-data table-panel">
          <ComparedInventory
            current={snapshot}
            checks={[...(catalog.current ?? []), ...(catalog.prior ?? [])]}
            currentTitle={source}
            earlier={previous}
            target={target}
            title={source}
          />
        </Panel>
      )}
      <BacklinkReport list={snapshot} title={source} target={target} checks={catalog.current} />
      {/* Source, date and size of the snapshot: once, at the bottom. */}
      <p className="page-stand">
        <span>
          {source} · {t('blDate', { date: formatDay(snapshot.date, locale) })}
        </span>
        <span>
          {snapshot.partial && <span className="state-text amber">{t('blPartial')} · </span>}
          {snapshot.partial && snapshot.total !== undefined
            ? t('blExcerpt', { count: snapshot.links.length, total: snapshot.total })
            : t('blRecords', { count: snapshot.links.length })}
        </span>
        {!(previous && !snapshot.partial && !previous.partial) && (
          <span>{t(snapshot.partial ? 'blPartialCompare' : 'blNoComparison')}</span>
        )}
      </p>
    </>
  )
}

function MarketWorkspace({ settings }: { settings: Settings }) {
  const { site, t, locale, search, openSite } = usePage()
  const { domain } = candidate(search.term ?? site.domain, [])
  const target = domain && linkTarget(search.url ?? domain, search.linkScope)
  const market: Market = {
    market: search.kwMarket ?? settings.market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
  const [text, change] = useState(target ? targetName(target) : '')
  const [draft, select] = useState<Market>()
  const label = marketLabel(market, locale, t)
  const globalLink = useGlobalLink(domain, market)
  function parameters(term: string, next: Market) {
    const same = domain === term && sameMarket(market, next)
    return {
      ...regionParams(next),
      kwLocation: next.location ?? undefined,
      zeit: search.zeit ?? '30',
      term,
      ansicht: 'links',
      marketDoc: same ? search.marketDoc : undefined,
      linkDoc: same ? search.linkDoc : domain === term ? globalLink : undefined,
    } as const
  }
  function apply(value: LinkTarget, next: Market) {
    const host = domain && search.linkDoc && belongsTo(value.host, domain) ? domain : value.host
    openSite(site, '/backlinks', {
      ...parameters(host, next),
      url: targetName(value),
      linkScope: value.scope,
    })
  }
  return (
    <>
      <Command
        value={text}
        change={change}
        submit={(value) => apply(value, market)}
        initial={target ? target.scope : undefined}
        hint={t('blImportIntro')}
      />
      <div className="feature-row split bl-meta">
        <Button
          icon="settings"
          aria-label={t('blChangeMarket') + ' · ' + label}
          onClick={() => select(market)}
        >
          {label}
        </Button>
        {domain && site.modules?.includes('competition') && (
          <Button icon="right" onClick={() => openSite(site, '/domain', parameters(domain, market))}>
            {t('domainOverview')} · {domain}
          </Button>
        )}
      </div>
      {draft && (
        <Dialog title={t('blChangeMarket')} closeLabel={t('close')} close={() => select(undefined)}>
          <div className="stack">
            <MarketFields
              value={draft}
              change={(next) =>
                select(next.market === draft.market ? next : { ...next, location: null })
              }
            />
            <Button
              disabled={!Market.safeParse(draft).success || !target}
              onClick={() => {
                const next = Market.safeParse(draft)
                if (!target || !next.success) return
                select(undefined)
                apply(target, next.data)
              }}
            >
              {t('blApplyMarket')}
            </Button>
          </div>
        </Dialog>
      )}
      {domain && target && belongsTo(target.host, domain) ? (
        <MarketPicker kind="marketLinks" domain={domain} market={market}>
          {(snapshot, previous, catalog) =>
            snapshot ? (
              <MarketResults
                key={JSON.stringify([search.linkDoc, search.zeit])}
                snapshot={snapshot}
                previous={previous}
                target={target}
                catalog={catalog}
              />
            ) : (
              <Notice
                title={t('blChooseImport', { domain })}
                description={t(site.canStart ? 'blImportHelp' : 'blImportRead')}
              />
            )
          }
        </MarketPicker>
      ) : (
        <Notice title={t('blInvalid')} />
      )}
    </>
  )
}

function ImportedLinks() {
  const { site, t, search } = usePage()
  const settings = useSiteOptions()
  return (
    <ResultPanel query={settings}>
      {(value) =>
        value.workspaceId === site.workspaceId && site.modules?.includes('backlinks') ? (
          <MarketWorkspace
            key={JSON.stringify([
              site.workspaceId,
              site.accessRevision,
              search.term,
              search.url,
              search.linkScope,
              search.kwMarket,
              search.kwLanguage,
              search.kwDevice,
              search.kwLocation,
            ])}
            settings={value}
          />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}

// The own website always opens the entry (E1) with its situation below. Another domain,
// an earlier day or a full list opens the situation (B2) with a way back. Saved imports,
// the website's own link list and pages without links keep their addresses.
export function Backlinks() {
  const { search, site } = usePage()
  const legacy =
    search.ansicht === 'seiten' ||
    search.ansicht === 'links' ||
    search.ansicht === 'bestand' ||
    search.term !== undefined ||
    search.linkDoc !== undefined ||
    search.entry !== undefined ||
    search.url !== undefined
  if (legacy) return <Inventories />
  const own = !search.blDomain || search.blDomain.trim().toLowerCase() === site.domain
  return !own || search.blTable || search.blAt ? <BacklinkSituation /> : <BacklinkEntry />
}

function Inventories() {
  const { site, t, search, openSite } = usePage()
  const view =
    search.ansicht === 'seiten'
      ? 'searchGap'
      : search.ansicht === 'links' || search.term !== undefined || search.linkDoc !== undefined
        ? 'market'
        : 'website'
  return (
    <div className="stack">
      <PageHeader<'website' | 'market' | 'searchGap'>
        title={t('blTitle')}
        tabs={{
          label: t('blInventories'),
          selected: view,
          items: [
            { id: 'website', label: t('blSiteLinks') },
            { id: 'market', label: t('blMarketLinks') },
            { id: 'searchGap', label: t('blSearchGap') },
          ],
          change: (id) => {
            if (id !== view)
              openSite(site, '/backlinks', {
                ...linkContext(search),
                ansicht: id === 'market' ? 'links' : id === 'searchGap' ? 'seiten' : 'bestand',
              })
          },
        }}
      />
      {view === 'searchGap' ? (
        <BacklinksSearchGap />
      ) : view === 'market' ? (
        <ImportedLinks />
      ) : (
        <WebsiteLinks />
      )}
    </div>
  )
}

export function BacklinkTool() {
  const { search } = useSessionPage()
  return <Preview key={[search.url, search.linkScope].join('/')} global />
}
