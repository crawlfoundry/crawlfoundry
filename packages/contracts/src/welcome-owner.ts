import { z } from 'zod'

const id = z.uuid().toLowerCase()
const digest = z.string().regex(/^[a-f0-9]{64}$/)

// Only the installed controller may collect these observations. They are not
// bearer tokens and must never serve as permission to spend.
export const WelcomePeer = z.strictObject({
  side: z.enum(['local', 'cloud']),
  epoch: id,
  installation: id,
  grant: id,
  owner: digest,
  role: digest,
  pairing: digest,
  until: z.int().positive(),
})
export const WelcomePeerCheck = z.strictObject({
  action: z.literal('welcome-peer'),
  side: WelcomePeer.shape.side,
  grant: id,
  organization: id,
})
export const WelcomeOwner = z.strictObject({
  action: z.literal('welcome-owner'),
  email: z.email().max(254).toLowerCase(),
  organization: id,
  relay: WelcomePeer,
  local: WelcomePeer,
  approval: z
    .strictObject({ binding: digest, evidenceHash: digest, confirmed: z.literal(true) })
    .optional(),
})
export const WelcomeReview = z.strictObject({
  binding: digest,
  linked: z.boolean(),
  emailVerified: z.boolean(),
})
