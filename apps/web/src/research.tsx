import { BacklinkTool } from './backlinks.tsx'
import { PromptExplorer } from './visibility-explorer.tsx'
import { BrandCheck } from './brand-check.tsx'
import { Button, Heading, Tabs, Notice } from '@crawlfoundry/ui'
import { useSessionPage, type Search } from './context.ts'
import { KeywordResearch } from './keyword-research.tsx'
import { KeywordLibrary } from './keyword-library.tsx'
import { KeywordDetail } from './keyword-detail.tsx'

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
      <Heading
        title={t('tools')}
        subtitle={t(selected === 'keywords' ? 'kwToolsInfo' : 'kwQuickTools')}
      />
      <Tabs
        label={t('tools')}
        items={items}
        selected={selected}
        change={(tool) => go('/tools', { tool })}
      />
      {selected === 'check' ? (
        <BrandCheck />
      ) : selected === 'links' ? (
        <BacklinkTool />
      ) : selected === 'prompts' ? (
        <PromptExplorer global />
      ) : (
        <KeywordResearch global />
      )}
    </div>
  )
}

export function Research() {
  const { path } = useSessionPage()
  if (path === '/tools') return <Tools />
  if (path === '/keyword') return <KeywordDetail />
  if (path === '/keywords') return <KeywordResearch />
  return <KeywordLibrary tracking={path === '/rankings'} />
}
