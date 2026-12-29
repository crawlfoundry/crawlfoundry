import { createMarketLibrary, libraryBytes } from '@crawlfoundry/core/market-library'
import { mountedSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { keywordRates } from '@crawlfoundry/core/dataforseo'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { GoogleConfig } from '@crawlfoundry/contracts/google'
import { DirectAutocomplete } from '@crawlfoundry/contracts/keywords'
import { LinkedSites, LocalVisibility, type ProviderOptions } from '@crawlfoundry/core/providers'

async function mountedSecret(
  directory: string,
  name: 'providers' | 'tracking' | 'market-library' | 'linked-umami',
): Promise<unknown> {
  const file = await open(
    join(directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      info.size >
        (name === 'market-library' ? libraryBytes + 8192 : name === 'linked-umami' ? 32768 : 16384) ||
      (process.platform !== 'win32' && (info.mode & 0o022) !== 0)
    )
      throw new Error('Unsafe provider secret file')
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile())
    return JSON.parse(raw)
  } finally {
    await file.close()
  }
}

// No ambient credentials, custom transports or trusted visitor headers in the shipped app.
// The app receives the active selection and its disclosure mode, never the autocomplete gateway credentials.
export async function productionProviders(
  origin: string,
  epoch: string,
  env: NodeJS.ProcessEnv = process.env,
  directory = '/run/secrets',
): Promise<ProviderOptions> {
  try {
    const options: ProviderOptions = {}
    // The nginx frontend has an outbound route. The default Caddy app does not.
    if (env.CF_SERVICE_MODE === 'cloud' && env.CF_GOOGLE_EGRESS === '1') options.cloudGoogle = true
    if (env.CF_VISIBILITY_LOCAL !== undefined)
      options.visibility = LocalVisibility.parse(JSON.parse(env.CF_VISIBILITY_LOCAL))
    if (
      env.CF_SUGGESTIONS_ENABLED !== undefined ||
      env.CF_SUGGESTION_SET !== undefined ||
      env.CF_SUGGESTION_SOURCE !== undefined
    ) {
      z.literal('1').parse(env.CF_SUGGESTIONS_ENABLED)
      options.suggestionsEnabled = true
      options.suggestionSet = z.uuid().parse(env.CF_SUGGESTION_SET)
      const source = env.CF_SUGGESTION_SOURCE
      if (source !== undefined && source !== 'gateway')
        options.suggestionDirect = DirectAutocomplete.parse(source)
    }
    if (env.CF_TRACKING_ID !== undefined) {
      const { password } = z
        .strictObject({
          id: z.literal(z.uuid().parse(env.CF_TRACKING_ID)),
          epoch: z.literal(z.uuid().parse(epoch)),
          origin: z.literal(origin),
          password: z.string().regex(/^[0-9a-f]{64}$/),
        })
        .parse(await mountedSecret(directory, 'tracking'))
      options.tracking = { address: 'http://umami:3000', username: 'cftracking', password }
    }
    if (env.CF_MARKET_LIBRARY !== undefined) {
      const expected = z.uuid().parse(env.CF_MARKET_LIBRARY)
      if (
        (options.suggestionSet && options.suggestionSet !== expected) ||
        (env.CF_PROVIDER_SET !== undefined && env.CF_PROVIDER_SET !== expected)
      )
        throw new Error('Mismatched provider set')
      const { entries } = z
        .strictObject({
          id: z.literal(expected),
          origin: z.literal(origin),
          epoch: z.literal(z.uuid().parse(epoch)),
          entries: z.unknown(),
        })
        .parse(await mountedSecret(directory, 'market-library'))
      options.marketLibrary = createMarketLibrary(entries, {
        external: env.CF_PROVIDER_SET !== undefined,
      })
    }
    if (env.CF_MARKET_SUPPLIER !== undefined) {
      options.marketSupplier = await mountedSupplier(env, origin, epoch, directory)
      const rates = keywordRates(options.marketSupplier)
      if (rates) options.keywordRates = rates
    }
    if (env.CF_LINKED_UMAMI !== undefined) {
      const expected = z.uuid().parse(env.CF_LINKED_UMAMI)
      for (const id of [env.CF_PROVIDER_SET, env.CF_MARKET_LIBRARY, options.suggestionSet])
        if (id !== undefined && id !== expected) throw new Error('Mismatched provider set')
      if (
        env.CF_CONNECT_PROFILE !== undefined ||
        (env.CF_SERVICE_MODE === 'cloud' && env.CF_PROVIDER_SET !== undefined)
      )
        throw new Error('Invalid linked profile')
      options.linkedUmami = z
        .strictObject({
          id: z.literal(expected),
          epoch: z.literal(z.uuid().parse(epoch)),
          origin: z.literal(origin),
          sites: LinkedSites,
        })
        .parse(await mountedSecret(directory, 'linked-umami')).sites
    }
    if (env.CF_PROVIDER_SET === undefined) return options
    const id = z.uuid().parse(env.CF_PROVIDER_SET)
    if (options.suggestionSet && id !== options.suggestionSet) throw new Error('Mismatched provider set')
    const config = z
      .strictObject({
        id: z.literal(id),
        epoch: z.literal(z.uuid().parse(epoch)),
        origin: z.literal(origin),
        external: z.literal(true),
        google: GoogleConfig.optional(),
      })
      .parse(await mountedSecret(directory, 'providers'))
    options.external = true
    if (config.google) options.google = config.google
    return options
  } catch {
    throw new Error('Invalid or missing provider configuration for this installation')
  }
}
