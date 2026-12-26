import { type Rule, ruleCategory, ruleLevel } from '@crawlfoundry/contracts/evidence'
import type { Label } from './messages.ts'
import type { Search } from './context.ts'
import { advice } from './evidence.tsx'

export type Level = NonNullable<Search['auditSeverity']>
export type IssueRow = {
  key: string
  title: Label
  why: Label
  fix: Label
  severity: Level
  count: number
  kind: Label
  priority?: Label
  rank?: number
  delta?: number
  rule: Rule
  hidden?: boolean
}
export function auditRule(rule: Rule, count: number): IssueRow {
  return {
    key: rule,
    title: rule,
    why: `auWhy_${rule}`,
    fix: advice(rule),
    // Notices are stored as warnings. The list groups them as review hints.
    severity: ruleLevel(rule),
    count,
    rule,
    kind: `auCat_${ruleCategory(rule)}`,
  }
}
