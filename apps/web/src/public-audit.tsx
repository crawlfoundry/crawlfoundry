import { useEffect, useState } from 'react'
import { Button, Check, Dialog, Notice, Select, SiteMark } from '@crawlfoundry/ui'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  auditPageLimit,
  renderPageLimit,
  seriesPageLimit,
  type PublicStatus,
} from '@crawlfoundry/contracts/audit'
import { assetRequestLimit, verificationPath } from '@crawlfoundry/contracts/fetch'
import { useExpired } from './evidence.tsx'
import {
  CrawlFields,
  linksOnly,
  unrestricted,
  pageLimitOptions,
  readCrawl,
  readScope,
  ScopeFields,
} from './audit-scope.tsx'
import { PublicPlan, usePublicPlan } from './public-plan.tsx'
import { displayDate, usePage } from './context.ts'
import { useAuditOptions, useAuditRules } from './audit-alert-state.ts'
import { AuditPresets } from './audit-presets-form.tsx'
import { errorLabel, RequestError } from './api.ts'
import { crawlPriceChanged, useCrawlPrice } from './empty-state-owner.tsx'

type Options = {
  pageLimit: number
  packageId?: PackageId | undefined
  renderRequired: boolean
  disabled: boolean
}
type Approval = PublicStatus['approval']
export function PublicAuditAction({
  open,
  setOpen,
  ...options
}: Options & { open: boolean; setOpen: (open: boolean) => void }) {
  const { t, client, site } = usePage()
  const { query } = useAuditOptions('public-https', client.publicStatus)
  const current = query.data?.approval
  const priceBlocked = !current?.cadence && site.crawlPriceVersion != null
  const { refetch } = query
  const expiresAt =
    current?.state === 'ready' || current?.state === 'offline' ? current.expiresAt : undefined
  const expired = useExpired(expiresAt ?? Infinity)
  useEffect(() => {
    if (expired) refetch().catch(() => undefined)
  }, [expired, refetch])
  if (current && current.origin !== 'https://' + site.domain)
    return options.renderRequired ? <Notice tone="amber" title={t('faPublicRenderUnavailable')} /> : null
  const rendering =
    query.data?.rendering === true && current?.state === 'ready' && !current.cadence && !current.schedule
  return (
    <>
      <Button icon="globe" onClick={() => setOpen(true)} disabled={query.isPending}>
        {t(
          current?.cadence
            ? current.state === 'ready' && !current.schedule
              ? 'faPlanCreate'
              : 'faPlanOpen'
            : current?.state === 'ready' && !priceBlocked
              ? 'faPublicStart'
              : current
                ? 'faPublicOpen'
                : 'faPublicSetup',
        )}
      </Button>
      {open &&
        (query.isError ? (
          <Dialog title={t('faPublic')} closeLabel={t('close')} close={() => setOpen(false)}>
            <Notice
              tone="red"
              alert
              title={t(errorLabel(query.error))}
              action={
                <Button
                  onClick={() => {
                    refetch().catch(() => undefined)
                  }}
                >
                  {t('retry')}
                </Button>
              }
            />
          </Dialog>
        ) : (
          current !== undefined && (
            <PublicDialog
              key={[
                current?.approvalId,
                current?.version,
                current?.state,
                priceBlocked,
                options.packageId,
                options.pageLimit,
                options.renderRequired,
                rendering,
              ].join('/')}
              {...options}
              disabled={options.disabled || query.isPlaceholderData}
              rendering={rendering}
              approval={current}
              priceBlocked={priceBlocked}
              close={() => setOpen(false)}
              refresh={() => {
                refetch().catch(() => undefined)
              }}
            />
          )
        ))}
    </>
  )
}

function PublicDialog({
  pageLimit: requestedLimit,
  packageId,
  renderRequired,
  rendering,
  disabled,
  approval,
  priceBlocked,
  close,
  refresh,
}: Options & {
  rendering: boolean
  approval: Approval
  priceBlocked: boolean
  close: () => void
  refresh: () => void
}) {
  const { t, locale, site, client, feed, generation, openSite } = usePage()
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [chosenLimit, setLimit] = useState(requestedLimit)
  const [selected, select] = useState(false)
  const [filters, setFilters] = useState(unrestricted)
  const [sitemap, setSitemap] = useState(false)
  const [crawlFields, setCrawl] = useState(linksOnly)
  const [assetsChosen, chooseAssets] = useState(false)
  const [confirmed, confirm] = useState(false)
  const [revoking, revoke] = useState(false)
  const [starting, setBusy] = useState(false)
  const [failure, fail] = useState<unknown>()
  const ready = approval?.state === 'ready'
  const file = approval?.method === 'file'
  const state = approval?.state
  const active = state === 'ready' || state === 'offline' || state === 'blocked'
  const plan = usePublicPlan(approval, resetApproval)
  const {
    scheduling,
    single,
    planning,
    canChoose,
    render,
    renderUnavailable,
    renderLimit,
    pageLimit,
    canAssets,
    assets,
    canStart,
  } = runMode()
  function runMode() {
    const scheduling = Boolean(approval?.cadence)
    const single = ready && !priceBlocked && !scheduling && !approval.schedule && !packageId
    // A new series starts unrestricted. Profiles and single-run choices never apply to it.
    const planning = ready && scheduling && !approval.schedule && !packageId

    const canChoose = rendering && single
    const render = !scheduling && (renderRequired || (canChoose && selected))
    const renderUnavailable = renderRequired && !rendering
    const chosen = Math.min(chosenLimit, planning ? seriesPageLimit : auditPageLimit)
    const renderLimit = Math.min(chosen, renderPageLimit)
    const pageLimit = render ? renderLimit : chosen
    // Resource status is an explicit single-run choice. Series, rechecks, rendering and profiles never carry it.
    const canAssets = single && !render
    const assets = canAssets && assetsChosen
    const canStart =
      ready && !priceBlocked && !approval?.schedule && !(scheduling && packageId) && !renderUnavailable
    return {
      scheduling,
      single,
      planning,
      canChoose,
      render,
      renderUnavailable,
      renderLimit,
      pageLimit,
      canAssets,
      assets,
      canStart,
    }
  }
  const price = useCrawlPrice(render ? 'all' : 'off')
  const rules = useAuditRules(single)
  const busy = starting || rules.busy
  const {
    crawlable,
    crawl,
    listing,
    selectable,
    sitemapChoice,
    selection,
    scope,
    saved,
    shownScope,
    minimum,
    maximum,
  } = crawlSelection()
  function crawlSelection() {
    // Sitemap mode and a URL list are single HTML runs. A list replaces the scope.
    const crawlable = single && !render && pageLimit > 1
    const crawling = crawlable && crawlFields.mode !== 'links'
    const crawl = crawling ? readCrawl(crawlFields, 'https://' + site.domain, pageLimit) : undefined
    const listing = crawling && crawlFields.mode === 'list'
    const selectable = (single || planning) && pageLimit > 1
    const sitemapChoice = selectable && !crawling
    const selection = selectable && !listing ? readScope(filters) : undefined
    const scope = selection?.data
    const saved = approval?.schedule
    const shownScope = saved ? saved.scope : scope
    const minimum = selection || sitemap || crawling ? 2 : 1
    const maximum = render ? renderPageLimit : planning ? seriesPageLimit : auditPageLimit
    return {
      crawlable,
      crawl,
      listing,
      selectable,
      sitemapChoice,
      selection,
      scope,
      saved,
      shownScope,
      minimum,
      maximum,
    }
  }
  const options = {
    pageLimit,
    ...(render && { render: true as const }),
    ...(sitemapChoice && sitemap && { sitemap: true as const }),
    ...(scope && { scope }),
    ...(crawl?.ok && crawl.crawl && { crawl: crawl.crawl }),
    ...(crawl?.ok && crawl.urls && { urls: crawl.urls }),
  }
  const invalid =
    disabled || selection?.success === false || crawl?.ok === false || (scheduling && !plan.valid)
  function resetApproval() {
    confirm(false)
    setKey(crypto.randomUUID())
    fail(undefined)
  }
  const submit = async () => {
    if (!approval || busy || (!revoking && (!canStart || invalid || !confirmed))) return
    const { approvalId, version, origin } = approval
    const identity = { approvalId, version, origin }
    setBusy(true)
    fail(undefined)
    try {
      if (revoking) await client.revokePublic(identity)
      else if (approval.cadence)
        await client.schedulePublic({
          ...identity,
          pageLimit,
          ...(selectable && sitemap && { sitemap: true as const }),
          ...(scope && { scope }),
          requestId: key,
          confirmed: true,
          cadence: approval.cadence,
          firstAt: plan.firstAt,
          runs: plan.runs,
          zone: 'UTC',
        })
      else
        await client.publicStart(key, {
          ...identity,
          ...options,
          ...(assets && { assets: true as const }),
          confirmed: true,
          ...(packageId ? { packageId } : {}),
        })
      if (feed.getSnapshot().generation !== generation) return
      close()
      feed.refresh()
    } catch (error) {
      if (feed.getSnapshot().generation !== generation) return
      if (!revoking && !scheduling && crawlPriceChanged(error)) {
        resetApproval()
        feed.refresh()
      }
      fail(error)
      refresh()
    } finally {
      setBusy(false)
    }
  }
  const action = () => {
    if (!busy) close()
  }
  function submitActions() {
    return (
      <>
        {failure !== undefined && (
          <Notice
            tone="red"
            alert
            title={t(
              failure instanceof RequestError && failure.code === 'forbidden'
                ? file
                  ? 'faPublicFileDenied'
                  : 'faPublicDenied'
                : errorLabel(failure),
            )}
          />
        )}
        <div className="actions end">
          {!revoking && active && (
            <Button variant="link" disabled={busy} onClick={() => revoke(true)}>
              {t(approval?.schedule ? 'faPlanStop' : 'faPublicRevoke')}
            </Button>
          )}
          <Button onClick={action} disabled={busy}>
            {t(revoking || canStart ? 'cancel' : 'close')}
          </Button>
          {(revoking || canStart) && (
            <Button
              variant="primary"
              icon={busy ? 'loading' : revoking ? 'shield' : 'play'}
              disabled={busy || (!revoking && (!confirmed || invalid))}
              onClick={() => {
                submit().catch(fail)
              }}
            >
              {t(revoking ? 'revokeKey' : scheduling ? 'faPlanCreate' : packageId ? 'recheck' : 'start')}
            </Button>
          )}
        </div>
      </>
    )
  }

  function confirmation(approval: NonNullable<Approval>) {
    return (
      <>
        {(saved || planning) && (
          <p>
            {t('faPlanImpact', {
              runs: saved?.runs ?? plan.runs,
              pages: saved?.pageLimit ?? pageLimit,
              total: (saved?.runs ?? plan.runs) * (saved?.pageLimit ?? pageLimit),
            })}
          </p>
        )}
        {approval.cadence ? (
          <PublicPlan
            approval={approval}
            cadence={approval.cadence}
            plan={plan}
            editable={canStart}
            busy={busy}
            recheck={!!packageId}
          />
        ) : (
          <p>{t(file ? 'faPublicFileInfo' : 'faPublicInfo')}</p>
        )}
        {canStart && render && <p>{t('faPublicRenderInfo')}</p>}
        {canStart && assets && <p>{t('faAssetsInfo', { limit: assetRequestLimit })}</p>}
        {canStart && (
          <Check
            label={t(
              scheduling
                ? 'faPlanConfirm'
                : render
                  ? 'faPublicRenderConfirm'
                  : assets
                    ? 'faAssetsConfirm'
                    : 'faPublicConfirm',
              { limit: assetRequestLimit },
            )}
            checked={confirmed}
            change={confirm}
            disabled={busy || invalid}
          />
        )}
      </>
    )
  }

  function runSummary(approval: NonNullable<Approval>) {
    return (
      <dl className="confirmation">
        <dt>{t('faPublicOwner')}</dt>
        <dd>
          <bdi>{file ? verificationPath : (approval.property ?? 'Google Search Console')}</bdi>
        </dd>
        <dt>{t('faPublicUntil')}</dt>
        <dd>{scheduling ? plan.utc(approval.expiresAt) : displayDate(approval.expiresAt, locale)}</dd>
        <dt>{t('pageLimit')}</dt>
        <dd>{saved?.pageLimit ?? pageLimit}</dd>
        {(shownScope || scheduling) && (
          <>
            <dt>{t('faScope')}</dt>
            <dd>
              {t('faScopeSummary', {
                depth: shownScope?.maxDepth ?? 0,
                included: shownScope?.include?.length ?? 0,
                excluded: shownScope?.exclude?.length ?? 0,
              })}
              {shownScope?.include && (
                <span className="sub">
                  {' · ' + t('faScopeInclude') + ': '}
                  <bdi>{shownScope.include.join(', ')}</bdi>
                </span>
              )}
              {shownScope?.exclude && (
                <span className="sub">
                  {' · ' + t('faScopeExclude') + ': '}
                  <bdi>{shownScope.exclude.join(', ')}</bdi>
                </span>
              )}
            </dd>
          </>
        )}
        {scheduling && (
          <>
            <dt>{t('faPlanSitemap')}</dt>
            <dd>
              {t(
                (saved ? saved.sitemap : sitemapChoice && sitemap)
                  ? 'faPlanSitemapOn'
                  : 'faPlanSitemapOff',
              )}
            </dd>
          </>
        )}
        <dt>{t('rendering')}</dt>
        <dd>{t(render ? 'faPublicRenderOn' : 'staticOnly')}</dd>
        {canAssets && (
          <>
            <dt>{t('faAssetsTitle')}</dt>
            <dd>{assets ? t('faAssetsPreview', { limit: assetRequestLimit }) : t('faAssetsOff')}</dd>
          </>
        )}
        <dt>{t('amount')}</dt>
        <dd>{priceBlocked ? price : t('cost')}</dd>
        {packageId && !scheduling && (
          <>
            <dt>{t('packageId')}</dt>
            <dd>
              <code>{packageId}</code>
            </dd>
          </>
        )}
      </dl>
    )
  }

  function crawlControls() {
    return (
      <>
        {canChoose && (
          <Check
            label={t('faPublicRender', { limit: renderLimit })}
            checked={selected}
            disabled={busy || disabled}
            change={(value) => {
              select(value)
              chooseAssets(false)
              resetApproval()
            }}
          />
        )}
        {canAssets && (
          <Check
            label={t('faAssets')}
            checked={assetsChosen}
            disabled={busy || disabled}
            change={(value) => {
              chooseAssets(value)
              resetApproval()
            }}
          />
        )}
        {crawlable && (
          <CrawlFields
            value={crawlFields}
            pageLimit={pageLimit}
            disabled={busy || disabled}
            invalid={crawl?.ok === false && crawlFields.urls.trim() !== ''}
            change={(next) => {
              setCrawl(next)
              resetApproval()
            }}
          />
        )}
        {sitemapChoice && (
          <Check
            label={t('faSitemap')}
            checked={sitemap}
            disabled={busy || disabled}
            change={(value) => {
              setSitemap(value)
              resetApproval()
            }}
          />
        )}
        {sitemapChoice && sitemap && <p>{t('faSitemapInfo')}</p>}
        {selectable && !listing && (
          <ScopeFields
            series={planning}
            value={filters}
            disabled={busy || disabled}
            invalid={selection?.success === false}
            change={(next) => {
              setFilters(next)
              resetApproval()
            }}
          />
        )}
      </>
    )
  }

  function limitsAndProfiles() {
    return (
      <>
        {(single || planning) && (
          <>
            {single && (
              <AuditPresets
                rules={rules}
                disabled={busy || disabled}
                rendering={rendering}
                value={selection?.success === false ? undefined : options}
                reset={resetApproval}
                apply={(profile) => {
                  setLimit(profile.pageLimit)
                  select(profile.render === true)
                  chooseAssets(false)
                  setSitemap(profile.sitemap === true)
                  setFilters({
                    depth: String(profile.scope?.maxDepth ?? ''),
                    include: profile.scope?.include?.join('\n') ?? '',
                    exclude: profile.scope?.exclude?.join('\n') ?? '',
                  })
                }}
              />
            )}
            <div className="field">
              <span>{t(planning ? 'faPlanPages' : 'aaLimit')}</span>
              <Select
                label={t(planning ? 'faPlanPages' : 'aaLimit')}
                value={String(pageLimit)}
                disabled={busy || disabled}
                options={pageLimitOptions(minimum, maximum, pageLimit).map((count) => ({
                  value: String(count),
                  label: t('aaPages', { count }),
                }))}
                change={(next) => {
                  setLimit(Number(next))
                  resetApproval()
                }}
              />
              {(minimum === 2 || pageLimit === 1) && <span className="sub">{t('aaScopeLimit')}</span>}
            </div>
          </>
        )}
      </>
    )
  }

  function approvalInstructions() {
    return (
      <>
        {renderUnavailable && <Notice tone="amber" title={t('faPublicRenderUnavailable')} />}
        {priceBlocked && ready && <Notice tone="amber" title={t('crPriceChanged')} />}
        {state && !ready && (
          <Notice
            tone="amber"
            title={t(
              state === 'offline'
                ? 'faPublicOffline'
                : state === 'expired'
                  ? 'faPublicExpired'
                  : state === 'revoked'
                    ? 'faPublicRevoked'
                    : 'faPublicBlocked',
            )}
          />
        )}
        {!ready && state !== 'offline' && !approval?.schedule && (
          <>
            <p>{t('faPublicGuide')}</p>
            <p>{t('faPublicFileSetup', { option: '--verification-directory DIR' })}</p>
            <p>{t('faPlanGuide', { option: '--repeat hourly|daily|weekly' })}</p>
            <dl className="confirmation">
              <dt>{t('organizationId')}</dt>
              <dd>
                <code>{site.organizationId}</code>
              </dd>
              <dt>{t('workspaceId')}</dt>
              <dd>
                <code>{site.workspaceId}</code>
              </dd>
              <dt>{t('faPublicCommand')}</dt>
              <dd>
                <code>approve-public-https</code>
              </dd>
            </dl>
            <div className="actions">
              <Button icon="search" onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}>
                {t('faPublicConnect')}
              </Button>
            </div>
          </>
        )}
      </>
    )
  }

  return (
    <Dialog
      title={t(revoking ? 'faPublicRevoke' : scheduling ? 'faPlanOpen' : 'faPublic')}
      close={action}
      closeLabel={t('close')}
    >
      <div className="stack fa-confirm">
        <div className="fa-target">
          <SiteMark domain={site.domain} />
          <div>
            <strong>
              <bdi>{'https://' + site.domain}</bdi>
            </strong>
            <span className="sub">
              <bdi>{site.organization}</bdi>
            </span>
          </div>
        </div>
        {revoking ? (
          <Notice tone="amber" title={t('faPublicRevokeHint')} />
        ) : (
          <>
            {approvalInstructions()}
            {approval && (ready || state === 'offline' || approval.schedule) && (
              <>
                {limitsAndProfiles()}
                {crawlControls()}
                {runSummary(approval)}
                {confirmation(approval)}
              </>
            )}
          </>
        )}
        {submitActions()}
      </div>
    </Dialog>
  )
}
