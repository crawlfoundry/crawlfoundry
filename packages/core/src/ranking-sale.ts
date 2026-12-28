import { z } from 'zod'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  CheckRankingProbe,
  CreditPrice,
  RankingAccess,
  RankingProbe,
} from '@crawlfoundry/contracts/supplier-contract'
import { decimal, scale, units } from './amount.ts'
import { digest } from './digest.ts'
import { ceilingCents, quotePrice } from './pricing.ts'
import { SeRankingRow, seRankingStatistics } from './providers/keyword-supplies.ts'
import { seRankingBalance, seRankingHttp, seRankingPost } from './providers/seranking.ts'
import type { Transport } from './providers/provider-http.ts'

export const exportPath = 'keywords/export'
export const ExportRequest = z.strictObject({
  source: z.string().regex(/^[a-z]{2}$/),
  keywords: z.array(z.string().min(1).max(1024)).min(1).max(1000),
})
type Request = z.infer<typeof ExportRequest>
export const exportUnits = (rate: CreditPrice, count: number) =>
  rate.credits * (rate.basis === 'row' ? count : 1)

export function creditCents(channel: 'cloud' | 'connect', credits: number, rate: string) {
  const unitPrice = decimal(units(rate), scale * 1000n)
  return quotePrice({
    channel,
    priceVersion: 1,
    currency: 'EUR',
    eurPerUnit: '1',
    lines: [{ id: 'credits', quantity: credits, unitPrice }],
  }).maximumCents
}

// The signed tariff must describe a billable answer. Never use an account-wide delta.
// Strip every field except the figures of the requested keywords before relaying them.
export function exportReceipt(request: Request, raw: string, rate: CreditPrice) {
  try {
    const rows = z.array(SeRankingRow).min(1).max(request.keywords.length).parse(JSON.parse(raw))
    const wanted = new Map(request.keywords.map((word) => [normalize(word), word]))
    for (const row of rows) {
      const key = normalize(row.keyword)
      const word = wanted.get(key)
      if (!word || (row.is_data_found && seRankingStatistics(row).state !== 'complete')) return null
      wanted.delete(key)
      row.keyword = word
      if (row.intents) row.intents = row.intents.filter((v) => /^[INCT]$/.test(v))
    }
    const answer = JSON.stringify(rows)
    return { answer, credits: exportUnits(rate, rows.length), proof: digest(answer) }
  } catch {
    return null
  }
}

const ProbeInput = RankingAccess.extend({
  ...CreditPrice.shape,
  maximumCents: z.int().positive().optional(),
  validUntil: z.int().positive().optional(),
})
function readProbe(input: string) {
  try {
    return ProbeInput.parse(JSON.parse(input))
  } catch {
    throw new Error('Review the account, credit tariff and confirmed maximum')
  }
}
function probeCents(price: CreditPrice) {
  return ceilingCents(decimal(units(price.eurPer1000Units) * BigInt(price.credits), scale * 1000n))
}
type Check = (request: CheckRankingProbe) => unknown
async function checkAccount(
  epoch: string,
  channel: CheckRankingProbe['channel'],
  account: string,
  apiKey: string,
  check: Check,
) {
  const hashes = { accountHash: digest(account), keyHash: digest(apiKey) }
  const request = CheckRankingProbe.parse({ action: 'check-ranking-probe', epoch, channel, ...hashes })
  if (!z.strictObject({ ready: z.literal(true) }).safeParse(await check(request)).success)
    throw new Error('Check the installation, close sales and use a separate account and key per channel')
  return hashes
}
export async function rankingPreview(
  epoch: string,
  channel: CheckRankingProbe['channel'],
  input: string,
  check: Check,
  send: Transport = seRankingHttp(),
) {
  const { apiKey, account, basis, credits, eurPer1000Units } = readProbe(input)
  const price = { basis, credits, eurPer1000Units }
  const { accountHash } = await checkAccount(epoch, channel, account, apiKey, check)
  const balance = await seRankingBalance(send, apiKey)
  if (!balance.active || balance.left < price.credits) throw new Error('Check the supplier account')
  return {
    payer: 'operator',
    currency: 'EUR',
    product: 'keywordMetrics',
    quantity: 1,
    reused: 0,
    accountHash,
    ...price,
    fees: 0,
    availableCredits: balance.left,
    maximumCents: probeCents(price),
    validUntil: Date.now() + 300000,
  }
}
export async function rankingProbe(
  epoch: string,
  options: unknown,
  input: string,
  check: Check,
  seal: (key: string) => string,
  send?: Transport,
) {
  const { channel } = z
    .strictObject({
      home: z.string().min(1),
      channel: z.enum(['cloud', 'connect']),
      confirm: z.literal(true),
    })
    .parse(options)
  const { account, apiKey, maximumCents, validUntil, ...price } = readProbe(input)
  if (
    !validUntil ||
    validUntil <= Date.now() ||
    validUntil > Date.now() + 300000 ||
    probeCents(price) !== maximumCents
  )
    throw new Error('Review the probe maximum and validity')
  const hashes = await checkAccount(epoch, channel, account, apiKey, check)
  const sealed = channel === 'cloud' ? RankingProbe.shape.sealed.unwrap().parse(seal(apiKey)) : null
  // The key's request queue and DNS lookup can outlast the preview.
  const transport =
    send ?? seRankingHttp(60000, undefined, () => Promise.resolve(Date.now() < validUntil))
  const balance = await seRankingBalance(transport, apiKey)
  if (!balance.active || balance.left < price.credits || validUntil <= Date.now())
    throw new Error('Review the account balance and the probe validity')
  const request = { source: 'de', keywords: ['berlin'] }
  const result = await seRankingPost(transport, apiKey, exportPath + '?source=de', {
    keywords: request.keywords,
  })
  const receipt = result.state === 'answered' && exportReceipt(request, result.raw, price)
  const row = receipt && z.array(SeRankingRow).parse(JSON.parse(receipt.answer))[0]
  if (!receipt || !row || !row.is_data_found || row.volume == null)
    throw new Error('No verified export receipt. Check the supplier before buying again')
  return RankingProbe.parse({
    action: 'probe-seranking',
    confirmed: true,
    epoch,
    channel,
    ...price,
    ...hashes,
    sealed,
    consumed: receipt.credits,
    proof: receipt.proof,
  })
}
