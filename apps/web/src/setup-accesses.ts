import type { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { SymbolName } from '@crawlfoundry/ui'
import type { z } from 'zod'
import type { Label } from './messages.ts'
import { configured, wantsModels, type Supply } from './setup-supply.ts'

export type OwnAccess = {
  id: 'google' | 'bing' | 'crux' | 'openrouter' | 'github'
  icon: SymbolName
  label: Label
  text: Label
  on: boolean
}
// What nobody else can connect for the operator. All of it is optional. The own mail server stands
// on the page of the sources.
export function ownAccesses(
  sources: z.infer<typeof SetupSources>,
  supply: Supply,
  modules: readonly Feature[],
  github: boolean,
): OwnAccess[] {
  const has = (...wanted: Parameters<typeof configured>[1][]) => configured(sources, ...wanted)
  const all: (OwnAccess | false | undefined)[] = [
    { id: 'google', icon: 'search', label: 'fsGoogle', text: 'fsGoogleText', on: has('google') },
    { id: 'bing', icon: 'globe', label: 'prvBing', text: 'fsBingText', on: has('bing') },
    { id: 'crux', icon: 'activity', label: 'prvCrux', text: 'fsSpeedText', on: has('crux') },
    wantsModels(supply, modules) && {
      id: 'openrouter',
      icon: 'jobs',
      label: 'fsAgentTexts',
      text: 'fsAgentTextsText',
      on: sources.uses.agents !== 'missing',
    },
    modules.includes('agents') && {
      id: 'github',
      icon: 'layers',
      label: 'fsGithub',
      text: 'fsGithubText',
      on: github,
    },
  ]
  return all.filter((access): access is OwnAccess => !!access)
}
