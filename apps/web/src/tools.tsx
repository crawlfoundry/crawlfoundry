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
  const [opened, setOpened] = useState<CheckKind>()
  const [begin, setBegin] = useState<Partial<Draft>>({})
  // The website named in the address or opened last is filled in until someone takes it out.
  const [without, setWithout] = useState(false)
  const sites = data.sites.filter((own) => own.modules?.includes('visibility'))
  const last = sites.find((own) => own.workspaceId === site?.workspaceId) ?? null
  const selected = target ? checkTabs[opened ?? 'links'] : (search.tool ?? items[0]?.id)
  if (!selected || (search.check && !target) || !items.some((item) => item.id === selected))
    return (
      <Notice
        title={t('notAvailable')}
        action={items.length ? <Button onClick={() => go('/tools')}>{t('tools')}</Button> : undefined}
      />
    )
  const kind = kinds[selected]
  const open = (tool: Tool, lead = '') => {
    setBegin({ lead })
    go('/tools', { tool, site: search.site })
  }
  const websites: WebsiteChoice = {
    sites,
    chosen: without ? null : last,
    choose: (own, draft) => {
      // Its own name was filled in and leaves with the website.
      setBegin(draft.brand === last?.domain ? { ...draft, brand: '' } : draft)
      setWithout(!own)
      go('/tools', { tool: selected, site: own?.workspaceId }, true)
    },
  }
  return (
    <div className="stack">
      <PageHeader
        title={t('tools')}
        tabs={{ label: t('tools'), items, selected, change: (tool) => open(tool) }}
      />
      {target ? (
        <OpenCheck
          key={target.number}
          target={target}
          tied={!!search.site}
          opened={setOpened}
          ask={(text) => open('prompts', text)}
        />
      ) : kind ? (
        <>
          {kind !== 'prompt' ? (
            <DomainCheck key={kind} kind={kind} />
          ) : websites.chosen ? (
            <SitePrompts key={websites.chosen.workspaceId} begin={begin} websites={websites} />
          ) : (
            <DomainCheck kind={kind} begin={begin} websites={websites} />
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
