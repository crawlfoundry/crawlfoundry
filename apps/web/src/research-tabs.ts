import type { HeaderTabs } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// The tabs of the keyword research. Each has its own address below /keywords.
const tabs = [
  { id: 'ideas', label: 'trIdeas' },
  { id: 'results', label: 'srpTitle' },
  { id: 'trends', label: 'trTitle' },
] as const
type Tab = (typeof tabs)[number]['id']
export function useResearchTabs(selected: Tab): HeaderTabs<Tab> {
  const { t, go, href, site } = usePage()
  const target = (tab: Tab) =>
    [
      tab === 'results' ? '/ergebnisse' : '/keywords',
      { site: site.workspaceId, ...(tab === 'trends' && { kwView: tab }) },
    ] as const
  return {
    label: t('keywordResearch'),
    items: tabs.map(({ id, label }) => ({ id, label: t(label) })),
    selected,
    change: (tab) => go(...target(tab)),
    href: (tab) => href(...target(tab)),
  }
}
