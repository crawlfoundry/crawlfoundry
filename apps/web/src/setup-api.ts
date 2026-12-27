import { hc } from 'hono/client'
import type { GuidedSetupApi } from '@crawlfoundry/server/guided-setup'
import type { ProvidersApi } from '@crawlfoundry/server/providers'
import type { SignupApi } from '@crawlfoundry/server/signup'
import { ModuleDefaults, type SetModuleDefaults } from '@crawlfoundry/contracts/modules'
import { SetupSources, SuggestionSetting } from '@crawlfoundry/contracts/provider-settings'
import {
  RegistrationLinks,
  SetupProgress,
  SetupServices,
  type RegistrationLinks as Links,
} from '@crawlfoundry/contracts/session'
import { SignupRequests } from '@crawlfoundry/contracts/signup'
import { read } from './api-response.ts'

const operator = hc<GuidedSetupApi>('/').api.v1.operator.setup
const registration = hc<SignupApi>('/').api.v1.operator.registration
const suggestions = hc<ProvidersApi>('/').api.v1.operator.providers.suggestions

// What the pages of the first setup read and store. Every answer is the new state.
export function setupApi(session: string) {
  const headers = { 'X-Crawl-Session': session }
  const by = (signal?: AbortSignal) => ({ headers, ...(signal && { init: { signal } }) })
  return {
    progress: (signal?: AbortSignal) => read(operator.$get({}, by(signal)), SetupProgress),
    keep: (json: SetupProgress) => read(operator.$post({ json }, { headers }), SetupProgress),
    modules: (signal?: AbortSignal) => read(operator.modules.$get({}, by(signal)), ModuleDefaults),
    setModules: (json: SetModuleDefaults) =>
      read(operator.modules.$post({ json }, { headers }), ModuleDefaults),
    services: (signal?: AbortSignal) => read(operator.services.$get({}, by(signal)), SetupServices),
    sources: (signal?: AbortSignal) => read(operator.sources.$get({}, by(signal)), SetupSources),
    registration: (signal?: AbortSignal) => read(registration.$get({}, by(signal)), SignupRequests),
    register: (chosen: SignupRequests['way']) =>
      read(registration.$post({ json: { chosen } }, { headers }), SignupRequests),
    link: (links: Links) =>
      read(
        registration.links.$post({ json: RegistrationLinks.parse(links) }, { headers }),
        SignupRequests,
      ),
    suggest: (enabled: boolean) =>
      read(suggestions.$post({ json: { enabled } }, { headers }), SuggestionSetting),
  }
}
