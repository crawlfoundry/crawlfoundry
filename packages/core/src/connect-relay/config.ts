import { join } from 'node:path'
import { z } from 'zod'
import { MailSettingsInput } from '@crawlfoundry/contracts/mail'
import { TrackingOffer } from '@crawlfoundry/contracts/sources'
import { RankingAccess } from '@crawlfoundry/contracts/supplier-contract'
import { AllowedOrigin } from '../connect-profile.ts'
import { digest } from '../digest.ts'
import { readSupplierSecret } from '../market-supplier-secret.ts'
import { directSettings } from '../providers/dataforseo-config.ts'
import { identity } from './signature.ts'

const privateKey = z.string().regex(/^[A-Za-z0-9_-]{64}$/)
// One file on the server. It names no customer, payers come from the links.
export const RelaySettings = z.strictObject({
  // Where the owner approves and tops up.
  cloud: AllowedOrigin,
  // The product pins the public halves of both keys.
  key: privateKey,
  nextPublicKey: z.string().min(40).max(200).nullable(),
  priceVersion: z.int().positive(),
  // Installations receive it with our margin included, at most six decimals.
  eurPerUsd: directSettings.shape.eurPerUsd.refine((rate) => /^\d{1,2}(?:\.\d{1,5})?$/.test(rate)),
  // The exchange rate is checked by hand. Without a fresh one nothing is sold.
  rateValidUntil: z.iso.date(),
  mail: MailSettingsInput.omit({ version: true })
    .extend({
      username: MailSettingsInput.shape.username.unwrap(),
      password: MailSettingsInput.shape.password.unwrap(),
      origin: AllowedOrigin,
    })
    .or(
      z.strictObject({
        origin: AllowedOrigin,
        sender: MailSettingsInput.shape.sender,
        apiKey: z.string().regex(/^re_[A-Za-z0-9_-]{16,256}$/),
        addressKey: z.string().regex(/^[a-f0-9]{64}$/),
        webhookSecret: z.string().regex(/^whsec_[A-Za-z0-9+/]{24,128}={0,2}$/),
      }),
    )
    .refine(({ sender }) => !/(?:@|\.)get-crawlfoundry\.com$/i.test(sender))
    .optional(),
  seranking: RankingAccess.optional(),
  dataforseo: directSettings.pick({ login: true, password: true }),
  openrouter: z.strictObject({ apiKey: z.string().min(16).max(512) }).nullable(),
})
export type RelaySettings = z.infer<typeof RelaySettings>
const PairingSettings = RelaySettings.pick({ cloud: true, key: true, nextPublicKey: true }).extend({
  mode: z.literal('pairing-only'),
})

// Names the wrong fields only, never a value.
export class RelaySettingsError extends Error {
  readonly fields: string[]
  constructor(fields: string[]) {
    super('Invalid relay settings')
    this.fields = fields
  }
}

function settings<T>(schema: z.ZodType<T>, raw: unknown) {
  const parsed = schema.safeParse(raw)
  if (!parsed.success)
    throw new RelaySettingsError([
      ...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'file')),
    ])
  return parsed.data
}

export function relayConfig(raw: unknown) {
  const { key, rateValidUntil, ...rest } = settings(RelaySettings, raw)
  const rateUntil = Date.parse(rateValidUntil) + 86_400_000
  return {
    ...rest,
    identity: identity(key),
    rateUntil,
    accounts: {
      seranking: rest.seranking ? digest(rest.seranking.account) : null,
      dataforseo: digest(rest.dataforseo.login.toLowerCase()),
      openrouter: rest.openrouter && digest(rest.openrouter.apiKey),
    },
  }
}
export type RelayConfig = ReturnType<typeof relayConfig>
export function relayProfile(raw: unknown) {
  if (!raw || typeof raw !== 'object' || !('mode' in raw)) return relayConfig(raw)
  const { key, ...profile } = settings(PairingSettings, raw)
  return { ...profile, identity: identity(key) }
}
// Mount the dedicated counter separately. A supplier profile alone cannot enable
// public tracking or point the relay at other internal services.
const TrackingProfile = z
  .strictObject({
    id: z.uuid(),
    epoch: z.uuid(),
    origin: z.literal('http://connect-umami:3000'),
    publicOrigin: AllowedOrigin.pipe(TrackingOffer.shape.origin),
    location: TrackingOffer.shape.location,
    scriptKey: z.string().regex(/^[a-f0-9]{64}$/),
    password: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(({ scriptKey, password }) => scriptKey !== password)
export type RelayProfile = ReturnType<typeof relayProfile> & {
  tracking?: z.infer<typeof TrackingProfile>
}
export async function mountedConfig(
  directory = process.env.CF_SECRET_DIR ?? '/run/secrets',
  env = process.env,
): Promise<RelayProfile> {
  const profile = relayProfile(await readSupplierSecret(join(directory, 'connect-relay')))
  if (env.CF_CONNECT_UMAMI_ID === undefined) return profile
  const tracking = settings(TrackingProfile, await readSupplierSecret(join(directory, 'connect-umami')))
  if (tracking.id !== env.CF_CONNECT_UMAMI_ID || tracking.epoch !== env.CF_EPOCH)
    throw new RelaySettingsError(['tracking'])
  return { ...profile, tracking }
}
