import type { ChatQuestion } from '@crawlfoundry/contracts/chat'
import type { chat } from '@crawlfoundry/database'
import type { z } from 'zod'
import { Fault } from './fault.ts'

type Wallet = Extract<chat.Terms, { payer: 'wallet' }>

export function chatFunding(terms: Wallet) {
  return {
    payer: terms.payer,
    currency: 'EUR' as const,
    maximumCents: terms.maximumCents,
    markupPercent: terms.markupPercent,
    approvalRequired: terms.approvalRequired,
  }
}

export function approval(terms: chat.Terms, question: z.infer<typeof ChatQuestion>) {
  const consent = 'wallet' in question ? question.wallet : undefined
  if ('reason' in terms || terms.payer !== 'wallet') {
    if (consent) throw new Fault('forbidden')
    return
  }
  if (
    terms.approvalRequired
      ? consent?.approved !== true || consent.maximumCents !== terms.maximumCents
      : consent !== undefined
  )
    throw new Fault('forbidden')
  return { stamp: terms.stamp, number: question.number, ...consent }
}
