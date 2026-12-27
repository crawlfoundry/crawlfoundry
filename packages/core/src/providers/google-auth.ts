import { createHash, createHmac } from 'node:crypto'
import { z } from 'zod'
import { GoogleConfig, type GoogleProvider } from '@crawlfoundry/contracts/google'
import { ProviderError } from '../sources.ts'
import { result, ProviderResponse, SignInError, type Transport } from './provider-http.ts'

export const scopes = {
  gsc: 'https://www.googleapis.com/auth/webmasters.readonly',
  ga4: 'https://www.googleapis.com/auth/analytics.readonly',
} as const
export const googleToken = 'https://oauth2.googleapis.com/token'
const bearer = z.string().regex(/^[!-~]{1,8192}$/)
const stored = z.strictObject({ refresh: bearer, both: z.literal(true) })
export function refreshValue(value: unknown) {
  return typeof value === 'string' ? bearer.parse(value) : stored.parse(value).refresh
}
const tokens = z.object({
  access_token: bearer,
  token_type: z.literal('Bearer'),
  scope: z.string().max(4096).optional(),
  expires_in: z.int().positive(),
  refresh_token: bearer.optional(),
})

export async function revokeGoogle(send: Transport, value: unknown, signal: AbortSignal) {
  await send({
    url: 'https://oauth2.googleapis.com/revoke',
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshValue(value) }).toString(),
  })
}

export function googleAuth(
  config: GoogleConfig,
  key: Buffer,
  redirect: string,
  network: (authorize?: () => Promise<boolean>) => Transport,
) {
  const { clientId, clientSecret } = GoogleConfig.parse({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    testing: config.testing,
  })
  const verifier = (state: string) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['google-pkce', clientId, redirect, state]))
      .digest('base64url')
  function start(providers: GoogleProvider[], state: string) {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: providers.map((provider) => scopes[provider]).join(' '),
      state,
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'false',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier(state)).digest('base64url'),
    })
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString()
  }
  async function exchange(
    providers: GoogleProvider[],
    body: Record<string, string>,
    authorize?: () => Promise<boolean>,
  ) {
    try {
      const grant = await result(
        network(authorize),
        {
          url: googleToken,
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            ...body,
            client_id: clientId,
            client_secret: clientSecret,
          }).toString(),
        },
        tokens,
      )
      // A code exchange must prove the grant. Refresh responses may omit unchanged scopes.
      if (grant.scope === undefined && body.grant_type === 'refresh_token') return { grant, providers }
      const names = new Set(grant.scope?.trim().split(/\s+/))
      const accepted = providers.filter((p) => names.has(scopes[p]))
      if (!accepted.length || accepted.length !== names.size) throw new SignInError('missing_scope')
      return { grant, providers: accepted }
    } catch (error) {
      if (error instanceof ProviderResponse && !error.oauth && error.status === 400)
        throw new ProviderError('access')
      throw error
    }
  }
  async function complete(requested: GoogleProvider[], state: string, code: string) {
    const { grant, providers } = await exchange(requested, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier(state),
      redirect_uri: redirect,
    })
    if (!grant.refresh_token) throw new SignInError('missing_refresh')
    return { refresh: grant.refresh_token, access: grant.access_token, providers }
  }
  async function access(provider: GoogleProvider, value: unknown, authorize?: () => Promise<boolean>) {
    const { grant, providers } = await exchange(
      typeof value === 'string' ? [provider] : ['gsc', 'ga4'],
      { grant_type: 'refresh_token', refresh_token: refreshValue(value) },
      authorize,
    )
    if (!providers.includes(provider)) throw new SignInError('missing_scope')
    return grant.access_token
  }
  return { start, complete, access }
}
