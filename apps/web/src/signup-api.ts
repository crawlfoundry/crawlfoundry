import { hc } from 'hono/client'
import type { SignupApi } from '@crawlfoundry/server/signup'
import type { WelcomeApi } from '@crawlfoundry/server/welcome'
import {
  Accepted,
  CodeState,
  ResetResult,
  SignupResult,
  SignupStarted,
  SignupState,
  WelcomeState,
} from '@crawlfoundry/contracts/signup'
import { bare, read } from './api-response.ts'

const guest = hc<SignupApi>('/').api.v1
const welcome = hc<WelcomeApi>('/').api.v1.organizations[':organizationId'].welcome
export const signupApi = {
  start: (email: string, password: string, proof: string) =>
    read(guest.signup.$post({ json: { email, password, proof } }), SignupStarted),
  invited: (token: string, name: string, password: string) =>
    read(guest.signup.invited.$post({ json: { token, name, password } }), SignupStarted),
  state: (ticket: string) => read(guest.signup.state.$post({ json: { ticket } }), SignupState),
  renew: (ticket: string) => read(guest.signup.renew.$post({ json: { ticket } }), SignupState),
  confirm: (ticket: string, code: string, password: string, receipt?: string) =>
    read(guest.signup.confirm.$post({ json: { ticket, code, password, receipt } }), SignupResult),
  forgot: (email: string, proof: string) =>
    read(guest['password-forgotten'].$post({ json: { email, proof } }), Accepted),
  resetState: (ticket: string) =>
    read(guest['password-forgotten'].state.$post({ json: { ticket } }), CodeState),
  reset: (email: string, code: string, password: string) =>
    read(guest['password-forgotten'].confirm.$post({ json: { email, code, password } }), ResetResult),
  welcomeState: (session: string, organizationId: string, signal: AbortSignal) =>
    read(
      welcome.$get(
        { param: { organizationId } },
        { headers: { 'X-Crawl-Session': session }, init: { signal } },
      ),
      WelcomeState,
    ),
  // Claims the gift once, afterwards it only reads.
  welcome: (session: string, organizationId: string) =>
    read(
      welcome.$post(
        { param: { organizationId } },
        { headers: { ...bare.headers, 'X-Crawl-Session': session } },
      ),
      WelcomeState,
    ),
}
