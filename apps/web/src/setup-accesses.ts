import type { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { SignupRequests } from '@crawlfoundry/contracts/signup'
import type { SymbolName } from '@crawlfoundry/ui'
import type { z } from 'zod'
import type { Label } from './messages.ts'
import { configured, mailRole, wantsModels, type MailRole, type Supply } from './setup-supply.ts'

export type OwnAccess = {
  id: 'google' | 'bing' | 'crux' | 'openrouter' | 'github' | 'mail'
  icon: SymbolName
  label: Label
  text: Label
  on: boolean
  small?: boolean
}
const mails = {
  own: ['fsMailSending', 'fsMailInvite'],
  codes: ['fsMailCodes', 'fsMailCodesText'],
  extra: ['fsMailExtra', 'fsMailExtraText'],
} as const satisfies Record<MailRole, readonly [Label, Label]>

// What nobody else can connect for the operator. All of it is optional.
export function ownAccesses(
  sources: z.infer<typeof SetupSources>,
  supply: Supply,
  registration: SignupRequests['way'] | undefined,
  modules: readonly Feature[],
  github: boolean,
): OwnAccess[] {
  const has = (...wanted: Parameters<typeof configured>[1][]) => configured(sources, ...wanted)
  const role = mailRole(supply, registration)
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
    role && {
      id: 'mail',
      icon: 'mail',
      label: mails[role][0],
      text: role === 'own' && registration === 'code' ? 'fsMailApprove' : mails[role][1],
      on: has('mail'),
      small: role === 'extra',
    },
  ]
  return all.filter((access): access is OwnAccess => !!access)
}
