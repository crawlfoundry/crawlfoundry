import { BacklinkTool } from './backlinks.tsx'
import { PromptExplorer } from './visibility-explorer.tsx'
import { BrandCheck } from './brand-check.tsx'
import { Button, PageHeader, Notice, Panel, SiteMark } from '@crawlfoundry/ui'
import { useSessionPage, type Search } from './context.ts'
import { KeywordDiscovery } from './keyword-discovery.tsx'
import { KeywordLibrary } from './keyword-library.tsx'
import { KeywordDetail } from './keyword-detail.tsx'
import { Rankings } from './rankings.tsx'

function Tools() {
  const { t, go, data, search } = useSessionPage()
  const enabled = (feature: 'visibility' | 'backlinks') =>
    data.sites.some((site) => site.modules?.includes(feature)) ||
    data.directory?.tools?.includes(feature)
  const items: { id: NonNullable<Search['tool']>; label: string }[] = []
  if (enabled('visibility')) {
    items.push({ id: 'check', label: t('bcTitle') }, { id: 'prompts', label: t('aiExplorer') })
  }
  if (enabled('backlinks')) items.push({ id: 'links', label: t('blTool') })
  const keywords = data.sites.some((site) => site.modules?.includes('keywords'))
  if (keywords && (search.tool === 'keywords' || !items.length))
    items.push({ id: 'keywords', label: t('keywordResearch') })
  const selected = search.tool ?? items[0]?.id
  if (!selected || !items.some((item) => item.id === selected))
    return (
      <Notice
        title={t('notAvailable')}
        action={items.length ? <Button onClick={() => go('/tools')}>{t('tools')}</Button> : undefined}
      />
    )
  return (
    <div className="stack">
      <PageHeader
        title={t('tools')}
        tabs={{ label: t('tools'), items, selected, change: (tool) => go('/tools', { tool }) }}
      />
      {selected === 'check' ? (
        <BrandCheck />
      ) : selected === 'links' ? (
        <BacklinkTool />
      ) : selected === 'prompts' ? (
        <PromptExplorer global />
      ) : (
        <ResearchSites />
      )}
    </div>
  )
}

// Keyword research belongs to a website: the tool page lists where it can start.
function ResearchSites() {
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

export function Research() {
  const { path } = useSessionPage()
  if (path === '/tools') return <Tools />
  if (path === '/keyword') return <KeywordDetail />
  if (path === '/keywords') return <KeywordDiscovery />
  if (path === '/rankings') return <Rankings />
  return <KeywordLibrary />
}
