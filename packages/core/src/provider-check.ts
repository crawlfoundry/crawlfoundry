import { z } from 'zod'
import {
  AiProviderKind,
  type ProviderKind,
  type ProviderSetupReason,
  type ProviderTestOutcome,
} from '@crawlfoundry/contracts/provider-settings'
import type { providerSettings } from '@crawlfoundry/database'
import { aiRefusal } from './providers/visibility-normalize.ts'
import { Fault, ProviderError } from './fault.ts'
import type { InstallationProfile } from './provider-profile.ts'
import { autocomplete } from './providers/autocomplete.ts'
import { chromeHistory } from './providers/chrome-ux.ts'
import { apiRoot } from './providers/dataforseo-products.ts'
import { ProviderResponse, providerHttp, type Transport } from './providers/provider-http.ts'
import { fetchModels, listRequest, modelPage } from './providers/provider-model-lists.ts'
import { seRankingBalance, seRankingHttp } from './providers/seranking.ts'

// Free, read-only checks. None of them starts a billable request.
export type Check = { outcome: ProviderTestOutcome; result: ProviderSetupReason | 'funded' | null }
const accountReply = z.object({
  status_code: z.int(),
  tasks_error: z.int().optional(),
  tasks: z
    .array(
      z.object({
        status_code: z.int().optional(),
        result: z
          .array(
            z.object({
              money: z.object({ balance: z.number() }).optional(),
            }),
          )
          .nullish(),
      }),
    )
    .nullish(),
})
function supplier(raw: string): Check {
  const reply = accountReply.parse(JSON.parse(raw))
  const task = reply.tasks?.[0]
  const code = reply.status_code === 20000 ? (task?.status_code ?? 20000) : reply.status_code
  if (code === 40100) return { outcome: 'auth', result: 'invalid_key' }
  if (code === 40200 || code === 40210) return { outcome: 'unavailable', result: 'balance' }
  // 40104 is a new account that still has to be confirmed.
  if ([40104, 40201, 40205].includes(code)) return { outcome: 'auth', result: 'blocked' }
  if (code !== 20000 || reply.tasks_error) return { outcome: 'unavailable', result: 'unavailable' }
  const balance = task?.result?.[0]?.money?.balance
  if (balance === undefined) return { outcome: 'ok', result: null }
  return balance > 0
    ? { outcome: 'ok', result: 'funded' }
    : { outcome: 'unavailable', result: 'balance' }
}
function router(reply: unknown): Check {
  const { data } = z
    .object({
      data: z.object({
        limit: z.number().nonnegative().nullable(),
        limit_remaining: z.number().nullish(),
        is_management_key: z.boolean().optional(),
        is_provisioning_key: z.boolean().optional(),
      }),
      error: z.never().optional(),
    })
    .parse(reply)
  if (data.is_management_key || data.is_provisioning_key)
    return { outcome: 'auth', result: 'wrong_organization' }
  if (data.limit === 0 || (data.limit_remaining != null && data.limit_remaining <= 0))
    return { outcome: 'unavailable', result: 'key_limit' }
  return { outcome: 'ok', result: null }
}
function refusal(error: unknown, kind: ProviderKind): Check {
  if (error instanceof ProviderResponse) {
    const reason = aiRefusal(error)
    if (kind !== 'crux' && kind !== 'autocomplete' && reason === 'balance')
      return { outcome: 'unavailable', result: 'balance' }
    // A bare 429 only asks to wait.
    if (reason === 'provider_limit' || (error.issue === 'quota' && error.status !== 429))
      return { outcome: 'unavailable', result: 'key_limit' }
    if (
      error.status === 403 &&
      (!error.diagnostic.errorCode || error.diagnostic.errorCode === 'permission_denied')
    )
      return { outcome: 'auth', result: 'blocked' }
    if (reason === 'access') return { outcome: 'auth', result: 'invalid_key' }
  }
  if (
    error instanceof ProviderError &&
    (error.issue === 'access' || (kind === 'crux' && error.issue === 'setup'))
  )
    return { outcome: 'auth', result: 'invalid_key' }
  return unreadable
}
const ok: Check = { outcome: 'ok', result: null }
const invalid: Check = { outcome: 'invalid', result: 'invalid_key' }
const unreadable: Check = { outcome: 'unavailable', result: 'unavailable' }
export async function probeProvider(
  kind: ProviderKind,
  profile: InstallationProfile,
  given?: Transport,
): Promise<ProviderTestOutcome> {
  return (await checkProvider(kind, profile, given)).outcome
}
export async function checkProvider(
  kind: ProviderKind,
  profile: InstallationProfile,
  given?: Transport,
): Promise<Check> {
  const send = given ?? providerHttp()
  try {
    if (kind === 'dataforseo') {
      const account = profile.dataforseo
      if (!account) return invalid
      const authorization =
        'Basic ' + Buffer.from(account.settings.login + ':' + account.password).toString('base64')
      const raw = await send({
        method: 'GET',
        url: apiRoot + 'appendix/user_data',
        headers: { authorization },
      })
      return supplier(raw)
    }
    if (kind === 'seranking') {
      if (!profile.seranking) return invalid
      const { active, left } = await seRankingBalance(given ?? seRankingHttp(), profile.seranking.apiKey)
      return active
        ? { outcome: 'ok', result: 'funded' }
        : { outcome: 'unavailable', result: left ? 'blocked' : 'balance' }
    }
    if (kind === 'autocomplete') {
      const config = profile.autocomplete
      if (!config) return invalid
      await autocomplete(config, send).suggest({
        ...('direct' in config ? { direct: config.direct } : {}),
        phrase: 'crawl foundry',
        language: 'en',
        market: 'US',
        vertical: 'web',
      })
      return ok
    }
    if (kind === 'crux') {
      if (!profile.chrome) return invalid
      // A website Chrome always knows. The question is free like every other.
      await chromeHistory(send, profile.chrome.key, { origin: 'https://web.dev' }, 'all')
      return ok
    }
    // Client pairs are checked on save.
    if (kind === 'bing' || kind === 'google') return invalid
    const ai = profile.ai[kind]
    if (!ai) return invalid
    const request =
      kind === 'openrouter'
        ? {
            url: 'https://openrouter.ai/api/v1/key',
            headers: { authorization: 'Bearer ' + ai.apiKey },
          }
        : kind === 'perplexity'
          ? // Authentication precedes rejection of the empty, unbillable request.
            {
              url: 'https://api.perplexity.ai/v1/agent',
              headers: { authorization: 'Bearer ' + ai.apiKey, 'content-type': 'application/json' },
              body: '{}',
            }
          : listRequest(kind, ai.apiKey)
    let raw: string
    try {
      raw = await send({ method: 'body' in request ? 'POST' : 'GET', ...request })
    } catch (error) {
      if (
        kind === 'perplexity' &&
        error instanceof ProviderResponse &&
        [400, 422].includes(error.status) &&
        !aiRefusal(error)
      )
        return ok
      throw error
    }
    const reply: unknown = JSON.parse(raw)
    if (kind === 'openrouter') return router(reply)
    if (kind === 'perplexity') z.object({ error: z.never().optional() }).parse(reply)
    else modelPage(kind, reply)
    return ok
  } catch (error) {
    return refusal(error, kind)
  }
}

// A new key is checked before it takes the place of the old one. The model list of a direct AI
// provider is that check. OpenRouter's list is public and Perplexity has none.
export async function checkNewKey(
  kind: ProviderKind,
  profile: InstallationProfile,
  send?: Transport,
): Promise<{ check: Check; list?: providerSettings.ModelFetch }> {
  const ai = AiProviderKind.safeParse(kind).data
  const access = ai && profile.ai[ai]
  const listed = access && ai !== 'openrouter' && ai !== 'perplexity'
  let check = listed ? ok : await checkProvider(kind, profile, send)
  requireValid(check)
  if (!ai || !access) return { check }
  const list = await fetchModels(ai, access.apiKey, send, (error) => {
    if (listed) check = refusal(error, kind)
  })
  if (listed && list.problem && check.outcome === 'ok') check = unreadable
  requireValid(check)
  return { check, list }
}
// An empty account and a used up limit say nothing against the key. It is stored with that result,
// and nothing counts it as ready.
export const validKey = ({ outcome, result }: Check) =>
  outcome === 'ok' || result === 'balance' || result === 'key_limit'
function requireValid(check: Check) {
  if (validKey(check)) return
  const { outcome, result } = check
  const fields = [{ path: 'secret', issue: result ?? outcome }]
  throw new Fault(result === 'unavailable' ? 'unavailable' : 'invalid_request', { fields })
}
