import { z } from 'zod'
import { Cents } from './access.ts'

// Provider amounts remain exact decimal strings. The EUR risk budget is
// independent of both a platform payment and an external invoice.
export const DecimalAmount = z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/)
export const Budget = z.strictObject({ maximumCents: Cents, eurPerUsd: DecimalAmount })
export const BudgetUsage = Budget.extend({ usedCents: Cents.nullable() })
