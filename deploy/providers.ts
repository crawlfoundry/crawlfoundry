import { checkedCloudTerms } from '@crawlfoundry/core/cloud-metrics'
import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  existsSync,
  unlinkSync,
  openSync,
  closeSync,
  constants,
  fstatSync,
  readFileSync,
} from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { GoogleConfig } from '@crawlfoundry/contracts/google'
import { LinkedSites } from '@crawlfoundry/core/providers'
import { DirectAutocomplete } from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { localFile } from './files.ts'
import { ConnectSelection, ConnectMount, checkedConnect } from './connect.ts'
import { createMarketLibrary, libraryBytes } from '@crawlfoundry/core/market-library'
import {
  productionSupplier,
  supplierJson,
  supplierSecret,
} from '@crawlfoundry/core/market-supplier-secret'

const { AllowedOrigin } = outboundPolicy({ BlockList, isIP })
const Settings = z
  .strictObject({
    external: z.boolean().optional(),
    linkedUmami: LinkedSites.optional(),
    connect: ConnectSelection.optional(),
    cloudMetrics: z.literal(true).optional(),
    marketLibrary: z.literal(true).optional(),
    marketSupplier: z.literal(true).optional(),
    google: GoogleConfig.optional(),
    autocomplete: z
      .union([
        z.strictObject({
          address: AllowedOrigin.refine((value) => value.startsWith('https://')),
          token: z
            .string()
            .min(32)
            .max(4096)
            .regex(/^[!-~]+$/),
        }),
        z.strictObject({ direct: DirectAutocomplete }),
      ])
      .optional(),
  })
  .refine(
    (value) =>
      (value.external ||
        !!value.linkedUmami ||
        !!value.connect ||
        !!value.autocomplete ||
        value.marketLibrary === true ||
        value.cloudMetrics === true) &&
      !(value.cloudMetrics && (value.external || value.connect || value.marketLibrary)) &&
      !(value.connect && (value.external || value.linkedUmami)) &&
      ((!value.google && !value.marketSupplier) || value.external),
  )

export type ProviderSettings = z.infer<typeof Settings>

// Only this non-secret selection is part of the installation and its update journal.
export const ProviderSet = z
  .strictObject({
    id: z.uuid(),
    external: z.boolean(),
    linkedUmami: z.literal(true).optional(),
    connect: ConnectMount.optional(),
    google: z.boolean(),
    suggestions: z.boolean(),
    cloudMetrics: z.literal(true).optional(),
    marketLibrary: z.literal(true).optional(),
    marketSupplier: z.literal(true).optional(),
    direct: DirectAutocomplete.optional(),
  })
  .refine(
    (value) =>
      (value.external ||
        !!value.linkedUmami ||
        !!value.connect ||
        value.suggestions ||
        value.marketLibrary === true ||
        value.cloudMetrics === true) &&
      !(value.cloudMetrics && (value.external || value.connect || value.marketLibrary)) &&
      !(value.connect && (value.external || value.linkedUmami)) &&
      ((!value.google && !value.marketSupplier) || value.external) &&
      (!value.direct || value.suggestions),
  )
export type ProviderSet = z.infer<typeof ProviderSet>

export function providerTemplates(set?: ProviderSet) {
  return [
    ...(set?.cloudMetrics ? ['cloud-metrics.yaml', 'cloud-supplier.yaml'] : []),
    ...(set?.external ? ['providers.yaml'] : []),
    ...(set?.linkedUmami ? ['linked-umami.yaml'] : []),
    ...(set?.connect ? ['connect-' + set.connect.side + '.yaml'] : []),
    ...(set?.marketLibrary ? ['market-library.yaml'] : []),
    // A file profile, otherwise the DataForSEO account from the installation settings.
    ...(set?.marketSupplier
      ? ['market-supplier.yaml']
      : set?.external
        ? ['market-installation.yaml']
        : []),
    ...(set?.suggestions ? ['suggestions.yaml'] : []),
  ]
}
export const marketService = (set?: ProviderSet) =>
  !!(set?.external || set?.cloudMetrics || set?.connect?.side === 'local')
export function providerServices(set?: ProviderSet) {
  return [...(marketService(set) ? ['market'] : []), ...(set?.suggestions ? ['suggestions'] : [])]
}

export async function readProviders(input: AsyncIterable<unknown>) {
  try {
    let length = 0
    const chunks: Buffer[] = []
    for await (const part of input) {
      if (!Buffer.isBuffer(part) || (length += part.byteLength) > 16384) throw new Error()
      chunks.push(part)
    }
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    return Settings.parse(supplierJson(raw))
  } catch {
    // Invalid JSON and schema diagnostics may contain credentials.
    throw new Error(
      'Invalid provider configuration. Supply a private UTF-8 JSON document of at most 16 KiB.',
    )
  }
}

type Secret =
  | 'cloud-card'
  | 'cloud-supplier'
  | 'providers'
  | 'linked-umami'
  | 'suggestions'
  | 'market-library'
  | 'market-supplier'
  | 'connect'
function path(home: string, name: Secret, id: string) {
  return join(home, 'secrets', name + '-' + z.uuid().parse(id))
}
export function providerFiles(home: string, set?: ProviderSet) {
  if (!set) return []
  return [
    ...(set.cloudMetrics
      ? [path(home, 'cloud-card', set.id), path(home, 'cloud-supplier', set.id)]
      : []),
    ...(set.connect ? [path(home, 'connect', set.id)] : []),
    ...(set.external ? [path(home, 'providers', set.id)] : []),
    ...(set.linkedUmami ? [path(home, 'linked-umami', set.id)] : []),
    ...(set.marketLibrary ? [path(home, 'market-library', set.id)] : []),
    ...(set.marketSupplier ? [path(home, 'market-supplier', set.id)] : []),
    ...(set.suggestions ? [path(home, 'suggestions', set.id)] : []),
  ]
}
export function removeProviderFiles(home: string, set?: ProviderSet) {
  for (const file of providerFiles(home, set)) if (existsSync(file)) unlinkSync(file)
}

type Target = { home: string; epoch: string; origin: string; cloud?: true | undefined }

export function readPrivateJson(file: string, limit: number, forbidden: number): unknown {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > limit ||
      (process.platform !== 'win32' && (info.mode & forbidden) !== 0)
    )
      throw new Error()
    return supplierJson(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)))
  } finally {
    closeSync(fd)
  }
}

export function prepareProviders(instance: Target, input: ProviderSettings) {
  return stage(instance, input)
}

function connectFile(
  instance: Target,
  selection: z.infer<typeof ConnectSelection>,
  previous?: ProviderSet,
) {
  try {
    const file = previous
      ? path(instance.home, 'connect', previous.id)
      : join(instance.home, 'connect.json')
    return checkedConnect(
      readPrivateJson(file, 16384, previous ? 0o022 : 0o077),
      selection,
      instance,
      previous?.connect,
    )
  } catch {
    throw new Error('Review the private Connect file, profile and installation')
  }
}

function cloudFiles(instance: Target, previous?: ProviderSet) {
  const { home, epoch, origin } = instance
  try {
    if (!instance.cloud || (previous && !previous.cloudMetrics)) throw new Error()
    const base = join(home, 'cloud-secrets')
    if (!previous) {
      const info = lstatSync(base)
      if (!info.isDirectory() || (process.platform !== 'win32' && info.mode & 0o077)) throw new Error()
    }
    const load = (name: 'cloud-card' | 'cloud-supplier') =>
      previous
        ? readPrivateJson(path(home, name, previous.id), 24576, 0o022)
        : readPrivateJson(join(base, name), 24576, 0o077)
    const card = load('cloud-card')
    const supplier = load('cloud-supplier')
    checkedCloudTerms(card, supplier, origin, epoch)
    return { card, supplier }
  } catch {
    throw new Error('Review the Cloud files, permissions, installation and account')
  }
}
export function checkMarketFiles(instance: Target & { providers?: ProviderSet | undefined }) {
  const set = instance.providers
  if (set?.cloudMetrics) cloudFiles(instance, set)
  if (set?.connect) connectFile(instance, set.connect, set)
}

export function prepareAutocomplete(
  instance: Target & { providers?: ProviderSet | undefined },
  enabled: boolean,
): ProviderSet | undefined {
  const current = instance.providers
  if (enabled && current?.suggestions && !current.direct)
    throw new Error('Disable the current autocomplete gateway before selecting direct suggestions.')
  if (enabled === !!current?.suggestions) return current
  if (
    !enabled &&
    !current?.external &&
    !current?.linkedUmami &&
    !current?.marketLibrary &&
    !current?.connect &&
    !current?.cloudMetrics
  )
    return undefined

  // Only rotate the active, validated copies. An operator may have edited the original import.
  const input: ProviderSettings = {
    external: !!current?.external,
    connect: current?.connect,
    cloudMetrics: current?.cloudMetrics,
    marketLibrary: current?.marketLibrary,
    marketSupplier: current?.marketSupplier,
    autocomplete: enabled ? { direct: 'google-web' } : undefined,
  }
  if (current?.linkedUmami) {
    try {
      input.linkedUmami = z
        .strictObject({ ...binding(instance, current), sites: LinkedSites })
        .parse(readPrivateJson(path(instance.home, 'linked-umami', current.id), 32768, 0o022)).sites
    } catch {
      throw new Error('Unable to prepare private provider files')
    }
  }
  if (current?.external) {
    try {
      const { google } = z
        .strictObject({
          ...binding(instance, current),
          external: z.literal(true),
          google: GoogleConfig.optional(),
        })
        .parse(readPrivateJson(path(instance.home, 'providers', current.id), 16384, 0o022))
      if (!!google !== current.google) throw new Error()
      input.google = google
    } catch {
      throw new Error('Unable to prepare private provider files')
    }
  }
  return stage(instance, input, current)
}

function binding(instance: Target, set: ProviderSet) {
  return {
    id: z.literal(set.id),
    epoch: z.literal(instance.epoch),
    origin: z.literal(instance.origin),
  }
}

function stage(instance: Target, input: ProviderSettings, previous?: ProviderSet) {
  const { home, epoch, origin } = instance
  const id = randomUUID()
  const { external, google, autocomplete } = input
  const connect = input.connect ? connectFile(instance, input.connect, previous) : undefined
  const set = ProviderSet.parse({
    id,
    ...(connect && { connect: connect.mount }),
    external: !!external,
    ...(input.linkedUmami && { linkedUmami: true }),
    google: !!google,
    suggestions: !!autocomplete,
    ...(input.cloudMetrics && { cloudMetrics: true }),
    ...(input.marketLibrary && { marketLibrary: true }),
    ...(input.marketSupplier && { marketSupplier: true }),
    ...(autocomplete && 'direct' in autocomplete ? { direct: autocomplete.direct } : {}),
  })
  const staged: string[] = []
  function save(name: Secret, value: unknown) {
    const file = path(home, name, id)
    localFile(file, JSON.stringify(value) + '\n', 0o444)
    staged.push(file)
  }
  try {
    if (input.cloudMetrics) {
      const profile = cloudFiles(instance, previous)
      save('cloud-card', profile.card)
      save('cloud-supplier', profile.supplier)
    }
    if (connect) save('connect', connect.config)
    if (external) save('providers', { id, epoch, origin, external, google })
    if (input.linkedUmami)
      save('linked-umami', { id, epoch, origin, sites: LinkedSites.parse(input.linkedUmami) })
    if (autocomplete) save('suggestions', autocomplete)
    if (input.marketSupplier) {
      const config = previous
        ? supplierSecret(previous.id, origin, epoch).parse(
            readPrivateJson(path(home, 'market-supplier', previous.id), 24576, 0o022),
          ).config
        : productionSupplier.parse(readPrivateJson(join(home, 'market-supplier.json'), 16384, 0o077))
      save('market-supplier', { id, origin, epoch, config })
    }
    if (input.marketLibrary) {
      const entries = previous
        ? z
            .strictObject({ ...binding(instance, previous), entries: z.unknown() })
            .parse(
              readPrivateJson(path(home, 'market-library', previous.id), libraryBytes + 8192, 0o022),
            ).entries
        : readPrivateJson(join(home, 'market-library.json'), libraryBytes, 0o077)
      createMarketLibrary(entries, { external: !!external })
      save('market-library', { id, origin, epoch, entries })
    }
    return set
  } catch {
    for (const file of staged) unlinkSync(file)
    throw new Error('Unable to prepare private provider files')
  }
}
