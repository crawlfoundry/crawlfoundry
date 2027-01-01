import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { z } from 'zod'

// Keep the original with the operator. Send only the match and its fingerprint.
function original(paths: string[] | undefined) {
  const [file] = z.tuple([z.string().min(1)]).parse(paths)
  const info = statSync(file)
  if (!info.isFile() || !info.size || info.size > 16 * 1024 * 1024)
    throw new Error('Supply one receipt file of up to 16 MiB')
  const bytes = readFileSync(file)
  return { bytes, evidenceSha256: createHash('sha256').update(bytes).digest('hex') }
}

export function agentReceipt(paths: string[] | undefined, input: string) {
  const match = z.record(z.string(), z.string()).parse(JSON.parse(input))
  if ('evidenceSha256' in match) throw new Error('The original receipt determines the fingerprint')
  const { evidenceSha256 } = original(paths)
  return { ...match, evidenceSha256 }
}

const statement = z.strictObject({
  organization: z.uuid(),
  workspace: z.uuid(),
  accountId: z.uuid(),
  model: z.string().min(1),
  ref: z.uuid(),
  externalId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{5,159}$/),
  currency: z.literal('USD'),
  outcome: z.enum(['charged', 'not_charged']),
  amountUsd: DecimalAmount,
})

// The operator authenticates the issuer. Never manufacture a link from time or price.
export function matchAgentReceipt(
  paths: string[],
  confirmed: boolean | undefined,
  owner: { organization: string | undefined; workspace: string | undefined },
  review: unknown,
) {
  if (!confirmed) throw new Error('Verify the original receipt and confirm with --confirm')
  const { bytes, evidenceSha256 } = original(paths)
  if (bytes.length > 4096) return null
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const parsed = statement.safeParse(JSON.parse(source))
  if (!parsed.success) return null
  const { organization, workspace, accountId, model, ref, externalId, outcome, amountUsd } = parsed.data
  // A flat string-only document must have exactly two strings per key.
  // Reject duplicates even when JSON.parse would silently keep the last amount.
  if (source.match(/"(?:[^"\\]|\\.)*"/g)?.length !== 2 * Object.keys(parsed.data).length) return null
  if (organization !== owner.organization || workspace !== owner.workspace) return null
  if (outcome === 'charged' ? !/[1-9]/.test(amountUsd) : amountUsd !== '0') return null

  const { pending } = z.object({ pending: z.array(z.record(z.string(), z.unknown())) }).parse(review)
  const calls = pending.filter((call) => call.ref === ref)
  const call = calls[0]
  if (calls.length !== 1 || !call || call.accountId !== accountId || call.model !== model) return null
  const run = z.uuid().safeParse(call.runId)
  if (!run.success) return null
  const receipt = { runId: run.data, ref, externalId, outcome, amountUsd, evidenceSha256 }
  return call.walletSale === true ? { ...receipt, accountId, model } : receipt
}
