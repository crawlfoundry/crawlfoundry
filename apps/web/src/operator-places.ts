import type { SymbolName } from '@crawlfoundry/ui'
import type { Search } from './context.ts'
import type { Label } from './messages.ts'

// The pages of the operator, the first group of the settings. The overview is the plain
// address, every other page is its section.
type Entry = { section: NonNullable<Search['s']>; label: Label; icon: SymbolName }
const overview: Entry = { section: 'operator', label: 'overview', icon: 'dashboard' }
export const operatorEntries: Entry[] = [
  overview,
  { section: 'figures', label: 'obMoney', icon: 'trend' },
  { section: 'runs', label: 'obRuns', icon: 'activity' },
  { section: 'users', label: 'adUsers', icon: 'team' },
  { section: 'organizations', label: 'adOrganizations', icon: 'org' },
  { section: 'registration', label: 'rgTitle', icon: 'user' },
  { section: 'providers', label: 'adProviders', icon: 'plug' },
  { section: 'connect', label: 'cnName', icon: 'link' },
  { section: 'sales', label: 'obSelling', icon: 'pause' },
  { section: 'payments', label: 'payAdmin', icon: 'wallet' },
  { section: 'system', label: 'adSystem', icon: 'monitor' },
]
export function operatorEntry(section: Search['s']) {
  return operatorEntries.find((entry) => entry.section === section) ?? overview
}
