import { z } from 'zod'
import { Chat } from '@crawlfoundry/contracts/chat'
import { manualAgentPurchase } from './connection.ts'

export const walletTerms = {
  payer: z.literal('wallet'),
  priceVersion: z.int().positive(),
  maximumCents: Chat.shape.limitCents,
  markupPercent: z.literal(50),
  approvalRequired: z.boolean(),
}
export type Approval = {
  stamp: string
  number: number
  approved?: true
  maximumCents?: number
}

export { manualAgentPurchase as purchase }
