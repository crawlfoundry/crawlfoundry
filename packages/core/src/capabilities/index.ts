import type { Texts } from '@crawlfoundry/contracts/agent/common'
import { aiVisibility } from './ai-visibility.ts'
import { actions } from './actions.ts'
import { audit } from './audit.ts'
import { content } from './content.ts'
import { backlinks } from './backlinks.ts'
import { competitors } from './competitors.ts'
import { domains } from './domains.ts'
import { automation } from './automation.ts'
import { exports } from './exports.ts'
import { keywords } from './keywords.ts'
import { knowledge } from './knowledge.ts'
import { purchases } from './purchases.ts'
import { local } from './local.ts'
import { rankings } from './rankings.ts'
import { registry } from './registry.ts'
import { reports } from './reports.ts'
import { research } from './research.ts'
import { searchConsole } from './search-console.ts'
import { sites } from './sites.ts'
import { organizationTeam } from './team.ts'
import { visitors } from './visitors.ts'
import { runs } from './runs.ts'
import { items } from './trash.ts'

export { allowedFor, bases, isShared, type Place, readsQuery } from './registry.ts'
// Every area that programs reach. Order of tools/list and of the REST document.
export const capabilities = registry([
  sites,
  purchases,
  actions,
  organizationTeam,
  knowledge,
  keywords,
  research,
  rankings,
  local,
  aiVisibility,
  domains,
  competitors,
  backlinks,
  content,
  audit,
  searchConsole,
  visitors,
  reports,
  automation,
  runs,
  exports,
  items,
])

// The activity also names a schedule with costs, which has no capability of its own. The text is
// the one of the app, so a capability that is gone has none.
const titles = new Map<string, Texts>([
  ...capabilities.capabilities.map(({ id, title }) => [id, title] as const),
  [
    'automation.schedules.confirm',
    { de: 'Zeitplan mit Kosten speichern', en: 'Save a schedule that costs money' },
  ],
])
export const titleOf = (id: string) => titles.get(id) ?? null
