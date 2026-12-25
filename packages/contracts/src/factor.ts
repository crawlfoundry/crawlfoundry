import { z } from 'zod'
import { Credentials } from './session.ts'

const AppCode = z.string().regex(/^[0-9]{6}$/)
const SpareCode = z.string().regex(/^[a-z2-9]{5}-[a-z2-9]{5}$/)
// The second step of signing in: a code of the app or one of the spare codes.
export const FactorLogin = z.strictObject({ code: AppCode.or(SpareCode) })
// gone: the ten minutes or five attempts are over, sign in again. locked: ten
// wrong codes in a row pause the second step of this account for 15 minutes.
export const FactorLoginResult = z.strictObject({ result: z.enum(['done', 'wrong', 'locked', 'gone']) })
export type FactorLoginResult = z.infer<typeof FactorLoginResult>

export const FactorState = z.strictObject({
  enabled: z.boolean(),
  // The operator of a hosted installation cannot work without it.
  required: z.boolean(),
  codesLeft: z.int().nonnegative().nullable(),
})
export type FactorState = z.infer<typeof FactorState>
export const FactorChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start'), password: Credentials.shape.password }),
  z.strictObject({ action: z.literal('confirm'), code: AppCode }),
  z.strictObject({ action: z.literal('codes'), password: Credentials.shape.password }),
  z.strictObject({ action: z.literal('off'), password: Credentials.shape.password }),
])
export type FactorChange = z.infer<typeof FactorChange>
export const FactorResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    state: FactorState,
    // Shown once. The server keeps both encrypted.
    setup: z.strictObject({ uri: z.string(), secret: z.string() }).optional(),
    codes: z.array(SpareCode).optional(),
  }),
  z.strictObject({ ok: z.literal(false), issue: z.enum(['password', 'code', 'conflict']) }),
])
export type FactorResult = z.infer<typeof FactorResult>
