import type { Feature } from '@crawlfoundry/contracts/modules'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Label } from './messages.ts'

// The modules as every page names them: the settings of a website and the setup of the installation.
type Task = 'find' | 'measure' | 'work'
type Shown = { task: Task; icon: SymbolName; name: Label; use: Label; rest: Label }
export const modules: Record<Feature, Shown> = {
  keywords: {
    task: 'find',
    icon: 'search',
    name: 'keywords',
    use: 'moKeywords',
    rest: 'moKeywordsOff',
  },
  competition: {
    task: 'find',
    icon: 'globe',
    name: 'competition',
    use: 'moCompetition',
    rest: 'moCompetitionOff',
  },
  backlinks: {
    task: 'find',
    icon: 'link',
    name: 'backlinks',
    use: 'moBacklinks',
    rest: 'moBacklinksOff',
  },
  visibility: {
    task: 'measure',
    icon: 'bot',
    name: 'visibility',
    use: 'moVisibility',
    rest: 'moVisibilityOff',
  },
  monitoring: {
    task: 'measure',
    icon: 'activity',
    name: 'monitoring',
    use: 'moMonitoring',
    rest: 'moMonitoringOff',
  },
  googleSearch: {
    task: 'measure',
    icon: 'trend',
    name: 'googleSearch',
    use: 'moGoogle',
    rest: 'moGoogleOff',
  },
  content: { task: 'work', icon: 'pages', name: 'content', use: 'moContent', rest: 'moContentOff' },
  agents: { task: 'work', icon: 'jobs', name: 'agents', use: 'moAgents', rest: 'moAgentsOff' },
  reports: { task: 'work', icon: 'chart', name: 'reports', use: 'moReports', rest: 'moReportsOff' },
  knowledge: {
    task: 'work',
    icon: 'book',
    name: 'knowledge',
    use: 'moKnowledge',
    rest: 'moKnowledgeOff',
  },
}
// In the order of the list above.
export const inOrder = (features: readonly Feature[]) => {
  const order = Object.keys(modules)
  return [...features].sort((a, b) => order.indexOf(a) - order.indexOf(b))
}
export const tasks = [
  { id: 'find', title: 'moFind', text: 'moFindText' },
  { id: 'measure', title: 'moMeasure', text: 'moMeasureText' },
  { id: 'work', title: 'moWork', text: 'moWorkText' },
] as const satisfies { id: Task; title: Label; text: Label }[]
