import { useState } from 'react'
import type { CheckKind } from '@crawlfoundry/contracts/domain-checks'
import { Button, PageHeader, Notice, Panel, SiteMark } from '@crawlfoundry/ui'
import { SavedAnswers } from './brand-check.tsx'
import type { Draft } from './checks-data.ts'
import { useSessionPage, type Search } from './context.ts'
import { checkTabs, DomainCheck, OpenCheck, useCheckTarget } from './domain-check.tsx'
import type { WebsiteChoice } from './domain-check-form.tsx'
import { SavedCitations } from './visibility-checker.tsx'
import { SitePrompts } from './visibility-explorer.tsx'

type Tool = NonNullable<Search['tool']>
const kinds = Object.fromEntries(
  Object.entries(checkTabs).map(([kind, tool]) => [tool, kind]),
) as Partial<Record<Tool, CheckKind>>

export function Tools() {
  const { t, go, data, search, site } = useSessionPage()
  const enabled = (feature: 'visibility' | 'backlinks') =>
    data.sites.some((site) => site.modules?.includes(feature)) ||
    data.directory?.tools?.includes(feature)
  const items: { id: Tool; label: string }[] = []
  if (enabled('visibility'))
    items.push(
      { id: 'checker', label: t('aiCheck') },
      { id: 'check', label: t('bcTitle') },
      { id: 'prompts', label: t('aiExplorer') },
    )
  if (enabled('backlinks')) items.push({ id: 'links', label: t('blTool') })
  const keywords = data.sites.some((site) => site.modules?.includes('keywords'))
  if (keywords && (search.tool === 'keywords' || !items.length))
    items.push({ id: 'keywords', label: t('keywordResearch') })
  // The address of a check names no tool. The check itself tells which one it belongs to.
  const target = useCheckTarget()
  const [begin, setBegin] = useState<Partial<Draft>>({})
  // The website named in the address or opened last is filled in until someone takes it out.
  const [without, setWithout] = useState(false)
  const sites = data.sites.filter((own) => own.modules?.includes('visibility'))
  const last = sites.find((own) => own.workspaceId === site?.workspaceId) ?? null
  const open = (tool: Tool, lead = '') => {
    setBegin({ lead })
    go('/tools', { tool, site: search.site })
  }
  const header = (selected: Tool) => (
    <PageHeader
      title={t('tools')}
      tabs={{ label: t('tools'), items, selected, change: (tool) => open(tool) }}
    />
  )
  const unavailable = (
    <Notice
      title={t('notAvailable')}
      action={items.length ? <Button onClick={() => go('/tools')}>{t('tools')}</Button> : undefined}
    />
  )
  if (target)
    return (
      <OpenCheck
        key={target.number}
        target={target}
        tied={!!search.site}
        ask={(text) => open('prompts', text)}
        render={(kind, check) =>
          items.some((item) => item.id === checkTabs[kind]) ? (
            <div className="stack">
              {header(checkTabs[kind])}
              {check}
            </div>
          ) : (
            unavailable
          )
        }
      />
    )
  const selected = search.tool ?? items[0]?.id
  if (!selected || search.check || !items.some((item) => item.id === selected)) return unavailable
  const kind = kinds[selected]
  const websites: WebsiteChoice = {
    sites,
    chosen: without ? null : last,
    choose: (own, draft) => {
      // Its own name was filled in and leaves with the website.
      setBegin(draft.brand === last?.domain ? { ...draft, brand: '' } : draft)
      setWithout(!own)
      go('/tools', { tool: selected, site: own?.workspaceId, tpModels: search.tpModels }, true)
    },
  }
  const own = search.tpModels === 'own'
  const ask = (models: boolean) =>
    go('/tools', { ...search, tpModels: models ? 'own' : undefined }, true)
  return (
    <div className="stack">
      {header(selected)}
      {kind ? (
        <>
          {kind !== 'prompt' ? (
            <DomainCheck key={kind} kind={kind} />
          ) : websites.chosen ? (
            <SitePrompts key={websites.chosen.workspaceId} {...{ begin, websites, own, ask }} />
          ) : (
            <DomainCheck {...{ kind, begin, websites }} asking={{ own, show: ask, models: null }} />
          )}
          {kind === 'brand' && <SavedAnswers />}
          {kind === 'mentions' && last && <SavedCitations key={last.workspaceId} sites={sites} />}
        </>
      ) : (
        <KeywordSites />
      )}
    </div>
  )
}

function KeywordSites() {
  const { t, data, openSite, href } = useSessionPage()
  const sites = data.sites.filter((site) => site.modules?.includes('keywords'))
  if (!sites.length) return <Notice title={t('notAvailable')} />
  return (
    <Panel title={t('kdPickSite')} className="kd-sites">
      <ul>
        {sites.map((site) => (
          <li key={site.workspaceId}>
            <Button
              variant="row"
              href={href('/keywords', { site: site.workspaceId })}
              onClick={() => openSite(site, '/keywords')}
            >
              <SiteMark domain={site.domain} />
              <span>
                <strong>{site.domain}</strong>
                <span className="sub">{site.organization}</span>
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  )
}
