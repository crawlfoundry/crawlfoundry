import { z } from 'zod'
import { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import { GoogleInvoice, PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { comparisonLimits } from '@crawlfoundry/contracts/content-comparison'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import {
  comparisonInstruction,
  comparisonOutputTokens,
  comparisonRequestBytes,
} from './content-comparison-topics.ts'

// One token per byte plus framing, as in Connect.
export const comparisonSize = {
  chars: comparisonRequestBytes * 3,
  tokens: comparisonOutputTokens,
  groups: comparisonLimits.calls,
  comparison: true,
}
export const ComparisonRequest = z.strictObject({
  model: z.string().min(1).max(200),
  verifyModel: z.literal(true),
  tools: z.tuple([]),
  maxOutputTokens: z.literal(comparisonOutputTokens),
  messages: z.tuple([
    z.strictObject({
      role: z.literal('system'),
      content: z.string().max(2000).refine(comparisonInstruction),
    }),
    z.strictObject({ role: z.literal('user'), content: z.string().max(comparisonSize.chars) }),
  ]),
})
export const Personal = z.strictObject({
  way: PersonalWay,
  model: z.string(),
  planStamp: z.string(),
  planId: z.uuid(),
  google: GoogleInvoice.optional(),
  maximumCents: z.literal(0),
})
export const Paid = z.strictObject({
  way: z.enum(['wallet', 'own_key', 'connect']),
  price: AgentModelPrice,
  binding: z.string(),
  rate: DecimalAmount,
  maximumCents: z.int().positive(),
  supplierCents: z.int().positive(),
  unitUsd: DecimalAmount,
  connect: z
    .strictObject({
      grantId: z.uuid(),
      opened: z.literal(true).optional(),
      priceVersion: z.int(),
      request: z.uuid(),
      proof: z.string(),
      expiresAt: z.int(),
      usd: DecimalAmount,
    })
    .optional(),
})
export const ComparisonPlan = z.union([Personal, Paid])
export type ComparisonPlan = z.infer<typeof ComparisonPlan>
