import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, EmptyState, GhostChart, GhostGrid, GhostTable, Icon, Panel } from '@crawlfoundry/ui'
import type { SymbolName } from '@crawlfoundry/ui'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { usePage, type Route } from './context.ts'
import type { Label } from './messages.ts'
import { DomainEditor } from './domains-editor.tsx'
import { useCrawlPrice, useLocked } from './empty-state-owner.tsx'
import { AuditStart } from './first-audit-crawl.tsx'
import { AddKeywords } from './keyword-dialogs.tsx'
import { useCommand } from './feature-state.tsx'
import { HideAllDialog } from './overview-hidden.tsx'
import { areas, tint } from './overview-parts.tsx'
import { missingAreas, type Area, type OverviewData, type Tiles } from './overview-data.ts'
import type { useOverviewData } from './overview-sources.ts'
import { useSiteOptions } from './site-options.ts'
import { InstallScript } from './source-install.tsx'
import { SourcePicker } from './source-picker.tsx'
import { useStartState } from './start.tsx'
import { AddPrompt } from './visibility-editor.tsx'

type Data = OverviewData & Pick<ReturnType<typeof useOverviewData>, 'sources'>
type Popup =
  | { kind: 'choose' | 'install'; state: SourceState }
  | { kind: 'keywords' | 'competition' | 'visibility' | 'hide' }

const steps = {
  audit: ['audit', 'ovWhyAudit', 'ovDoAudit'],
  googleSearch: ['search', 'ovWhySearch', 'msSearchSetup'],
  monitoring: ['team', 'ovWhyTraffic', 'ovDoTraffic'],
  keywords: ['bookmark', 'ovWhyKeywords', 'ovDoKeywords'],
  rankings: ['trend', 'ovWhyRankings', 'ovDoRankings'],
  competition: ['globe', 'ovWhyRivals', 'ovDoRivals'],
  backlinks: ['link', 'ovWhyLinks', 'ovDoLinks'],
  visibility: ['bot', 'ovWhyAI', 'ovDoAI'],
} as const satisfies Record<Area, [SymbolName, Label, Label]>
// These starts belong to a page of their own. The page names the price first.
const pages: Partial<Record<Area, Route>> = {
  audit: '/audit',
  rankings: '/rankings',
  backlinks: '/backlinks',
}
// With this many areas in use the page is an overview. The rest becomes one quiet line each.
const settled = 3

// What the person can still set up: named once, below the areas in use.
export function OverviewSetup({ tiles, data, used }: { tiles: Tiles; data: Data; used: number }) {
  const { t, site, client, openSite } = usePage()
  const { run, pending, problem } = useCommand()
  const start = useStartState()
  const price = useCrawlPrice(site.offline ? 'auto' : 'off')
  const [popup, open] = useState<Popup>()
  const close = () => open(undefined)
  const { sources, keywords } = data
  const available = (area: Area) => {
    if (area !== 'monitoring' && area !== 'googleSearch') return site.canStart
    const state = sources[area]
    // Without a Google access of the installation the same dialog sets it up.
    return state?.canManage === true && (area === 'googleSearch' || state.providers.length > 0)
  }
  const unset = missingAreas(tiles).filter(available)
  const missing = unset.filter((area) => !site.overviewHidden?.includes(area))
  const compact = used >= settled
  // The button of a hidden area leaves with it, so the focus moves on to the list.
  const list = useRef<HTMLUListElement>(null)
  const left = useRef(missing.length)
  const hiding = useRef(false)
  useEffect(() => {
    if (hiding.current && missing.length < left.current) {
      hiding.current = false
      const next = list.current ?? document.querySelector<HTMLElement>('main h1')
      next?.focus({ preventScroll: true })
    }
    left.current = missing.length
  }, [missing.length])
  if (!missing.length)
    return used ? null : unset.length && site.canManage ? <AllHidden /> : <NothingYet />

  function hidden() {
    hiding.current = true
  }
  function hide(area: Area) {
    run(() => client.arrangeOverview({ hide: [area], show: [] }), hidden)
  }

  function begin(area: Area) {
    const page = pages[area]
    if (page) return openSite(site, page)
    if (area === 'monitoring' || area === 'googleSearch') {
      const state = sources[area]
      return state && open({ kind: 'choose', state })
    }
    if (area === 'keywords' || area === 'competition' || area === 'visibility') open({ kind: area })
  }
  function reason(area: Area) {
    if (area === 'rankings' && keywords?.total) return t('ovWhyRankingsSaved', { count: keywords.total })
    if (area === 'googleSearch' && site.latest)
      return t('ovWhySearchAudit', { count: site.latest.pagesChecked })
    return t(steps[area][1])
  }
  function label(area: Area) {
    if (area === 'googleSearch' && !sources.googleSearch?.providers.length) return t('gcSetup')
    return t(steps[area][2])
  }
  // Only prices the server names. The other starts show theirs before anything is bought.
  function cost(area: Area) {
    if (area === 'audit') return price
    return area === 'monitoring' || area === 'googleSearch' ? t('esFree') : null
  }
  // The crawl dialog opens here while the website can be reached for one.
  const ready = site.offline || !site.origin || site.httpReady
  function hideButton(area: Area) {
    if (!site.canManage) return null
    return (
      <Button
        variant="ghost"
        icon="unwatch"
        className="ov-hide"
        aria-label={t('ovHide', { area: t(areas[area][0]) })}
        title={t('ovHideHint')}
        disabled={pending}
        onClick={() => hide(area)}
      />
    )
  }
  function action(area: Area, first: boolean): ReactNode {
    if (area === 'audit' && first && ready) return <AuditStart state={start} />
    return (
      <Button variant={first ? 'primary' : 'plain'} onClick={() => begin(area)}>
        {label(area)}
      </Button>
    )
  }

  return (
    <>
      {problem}
      <Panel
        className="ov-setup"
        title={t(used ? 'ovMissing' : 'ovStart')}
        tools={
          !!used &&
          missing.length > 1 &&
          site.canManage && (
            <Button variant="ghost" onClick={() => open({ kind: 'hide' })}>
              {t('ovHideAll')}
            </Button>
          )
        }
      >
        <ul ref={list} tabIndex={-1} className={compact ? 'compact' : ''}>
          {missing.map((area, index) => (
            <li key={area}>
              <span className="tile" {...tint(area)}>
                <Icon name={steps[area][0]} />
              </span>
              <strong>{t(areas[area][0])}</strong>
              {compact ? (
                <>
                  <Button variant="link" onClick={() => begin(area)}>
                    {label(area)}
                  </Button>
                  {hideButton(area)}
                </>
              ) : (
                <>
                  <span className="ov-why">{index ? t(steps[area][1]) : reason(area)}</span>
                  <span className="ov-price">{cost(area)}</span>
                  <span className="ov-start">
                    {action(area, !index)}
                    {hideButton(area)}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      </Panel>
      {popup?.kind === 'choose' && (
        <SourcePicker
          state={popup.state}
          close={close}
          complete={(state) => {
            if (state.install) open({ kind: 'install', state })
            else close()
          }}
        />
      )}
      {popup?.kind === 'install' && <InstallScript initial={popup.state} close={close} />}
      {popup?.kind === 'keywords' && <AddKeywords close={close} done={close} />}
      {popup?.kind === 'competition' && <AddRival close={close} />}
      {popup?.kind === 'hide' && <HideAllDialog hide={missing} done={hidden} close={close} />}
      {popup?.kind === 'visibility' && <AddPrompt tracked close={close} />}
    </>
  )
}

export function AddRival({ close, saved }: { close: () => void; saved?: () => void }) {
  const options = useSiteOptions()
  if (options.isPending) return null
  return (
    <DomainEditor
      draft={{ domain: '', market: options.data?.market ?? 'DE' }}
      close={close}
      saved={saved}
    />
  )
}

function Backdrop() {
  const { t } = usePage()
  return (
    <>
      <GhostGrid columns="1fr 1fr">
        <GhostChart label={t('monitoring')} />
        <GhostChart label={t('googleSearch')} />
      </GhostGrid>
      <GhostGrid columns="1fr 1fr 1fr">
        {(['rankings', 'audit', 'kwTotal'] as const).map((name) => (
          <GhostTable key={name} label={t(name)} columns={['', '']} rows={4} />
        ))}
      </GhostGrid>
    </>
  )
}

// A person who may only read, on a website without any data.
function NothingYet() {
  const { t } = usePage()
  const lock = useLocked(true)
  return <EmptyState state="locked" backdrop={<Backdrop />} title={t('ovLocked')} ask={lock.ask} />
}

function AllHidden() {
  const { t, site, href, openSite } = usePage()
  const target = { s: 'general' } as const
  return (
    <EmptyState
      state="empty"
      backdrop={<Backdrop />}
      title={t('ovAllHidden')}
      action={
        <Button
          variant="primary"
          href={href('/einstellungen', { ...target, site: site.workspaceId })}
          onClick={() => openSite(site, '/einstellungen', target)}
        >
          {t('ovChooseAreas')}
        </Button>
      }
    />
  )
}
