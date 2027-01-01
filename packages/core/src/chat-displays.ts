// The queries whose answers a display of the chat can draw (compact in apps/web/src/displays).
// tests/db/chat-figures.test.ts draws the example of each. Other answers stay text with a source.
const drawn = {
  ai: ['ai_visibility.summary', 'ai_visibility.answers', 'ai_visibility.answer'],
  audit: ['audit.overview', 'audit.trends', 'audit.findings', 'audit.runs'],
  domain: ['domains.summary', 'domains.history', 'domains.trends', 'domains.changes'],
  keywords: ['keywords.summary', 'keywords.list'],
  local: ['local.measurement', 'local.measurements', 'local.points', 'local.competitors'],
  page: ['audit.page'],
  rankings: [
    'rankings.summary',
    'rankings.timeline',
    'rankings.movers',
    'rankings.groups',
    'rankings.table',
    'rankings.history',
    'rankings.heatmap',
    'rankings.competitors',
    'rankings.competitor_timeline',
  ],
  report: ['reports.content'],
  task: ['actions.task', 'actions.events'],
} as const satisfies Record<string, readonly string[]>
type DrawnQuery = (typeof drawn)[keyof typeof drawn][number]

const displays = new Map<string, string>(
  Object.entries(drawn).flatMap(([name, ids]) => ids.map((id) => [id, name] as const)),
)
export const displayOf = (id: string) => displays.get(id)
export const drawnQueries = [...displays.keys()] as [DrawnQuery, ...DrawnQuery[]]
