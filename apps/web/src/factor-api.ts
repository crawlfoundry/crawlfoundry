import { hc } from 'hono/client'
import type { SessionApi } from '@crawlfoundry/server/session'
import {
  FactorLoginResult,
  FactorResult,
  FactorState,
  type FactorChange,
} from '@crawlfoundry/contracts/factor'
import { read } from './api.ts'

const sessions = hc<SessionApi>('/').api.v1
const headers = (session: string) => ({ headers: { 'X-Crawl-Session': session } })
export const factorApi = {
  finish: (code: string) => read(sessions.login.factor.$post({ json: { code } }), FactorLoginResult),
  state: (session: string, signal: AbortSignal) =>
    read(sessions.account.factor.$get({}, { ...headers(session), init: { signal } }), FactorState),
  change: (session: string, json: FactorChange) =>
    read(sessions.account.factor.$post({ json }, headers(session)), FactorResult),
}
