import { createHash, createHmac } from 'node:crypto'
import { z } from 'zod'
import { GoogleConfig, type GoogleProvider } from '@crawlfoundry/contracts/google'
import { ProviderError } from '../sources.ts'
import { result, ProviderResponse, type Transport } from './provider-http.ts'

const scopes = {
  gsc: 'https://www.googleapis.com/auth/webmasters.readonly',
  ga4: 'https://www.googleapis.com/auth/analytics.readonly',
} as const
const bearer = z.string().regex(/^[!-~]{1,8192}$/)
const tokens = z.object({
  access_token: bearer,
  token_type: z.literal('Bearer'),
  scope: z.string().max(4096).optional(),
  expires_in: z.int().positive(),
  refresh_token: bearer.optional(),
})

export function googleAuth(
  config: GoogleConfig,
  key: Buffer,
  redirect: string,
  network: (authorize?: () => Promise<boolean>) => Transport,
) {
  const { clientId, clientSecret } = GoogleConfig.parse(config)
  const verifier = (state: string) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['google-pkce', clientId, redirect, state]))
      .digest('base64url')
  function start(provider: GoogleProvider, state: string) {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: scopes[provider],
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
    provider: GoogleProvider,
    body: Record<string, string>,
    authorize?: () => Promise<boolean>,
  ) {
    try {
      const grant = await result(
        network(authorize),
        {
          url: 'https://oauth2.googleapis.com/token',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            ...body,
            client_id: clientId,
            client_secret: clientSecret,
          }).toString(),
        },
        tokens,
      )
      // Google can return a narrower grant. Never silently accept a different privilege.
      if (grant.scope !== undefined && grant.scope.trim() !== scopes[provider])
        throw new ProviderError('access')
      return grant
    } catch (error) {
      if (error instanceof ProviderResponse && error.status === 400) throw new ProviderError('access')
      throw error
    }
  }
  async function complete(provider: GoogleProvider, state: string, code: string) {
    const grant = await exchange(provider, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier(state),
      redirect_uri: redirect,
    })
    if (!grant.refresh_token) throw new ProviderError('access')
    return grant.refresh_token
  }
  async function access(provider: GoogleProvider, value: unknown, authorize?: () => Promise<boolean>) {
    const grant = await exchange(
      provider,
      {
        grant_type: 'refresh_token',
        refresh_token: bearer.parse(value),
      },
      authorize,
    )
    return grant.access_token
  }
  return { start, complete, access }
}
