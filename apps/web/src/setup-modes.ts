import type { SymbolName } from '@crawlfoundry/ui'
import type { Label } from './messages.ts'
import type { SetupMode } from './setup-progress.ts'

// What an installation is for.
export const modes = [
  { value: 'team', icon: 'team', title: 'fsTeam', text: 'fsTeamText' },
  { value: 'agency', icon: 'org', title: 'fsAgency', text: 'fsAgencyText' },
  { value: 'platform', icon: 'wallet', title: 'fsPlatform', text: 'fsPlatformText' },
] as const satisfies { value: SetupMode; icon: SymbolName; title: Label; text: Label }[]
