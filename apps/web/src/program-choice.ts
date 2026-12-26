import {
  presetRights,
  type ConnectionPreset,
  type ConnectionRights,
} from '@crawlfoundry/contracts/agent/connections'
import {
  usualBudget,
  type BudgetTerms,
  type ConfirmBudget,
  type PurchasePayer,
} from '@crawlfoundry/contracts/agent/budgets'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { Cents } from '@crawlfoundry/contracts/access'
import { PurchaseGroup } from '@crawlfoundry/contracts/agent/purchases'

// What an owner chooses for one program. Three levels answer most questions, the areas
// refine them. The server only ever sees the rights and the budget that follow from it.
export type Level = Exclude<ConnectionPreset, 'custom'>
export const levels = ['view', 'work', 'buy'] as const satisfies readonly Level[]
export type AreaRight = 'off' | 'read' | 'write'
export type Lifetime = '' | '30' | '90' | '365'
export type Money = Omit<BudgetTerms, 'groups'>
export type Choice = {
  sites: string[]
  // buy exactly while there is a budget.
  level: Level
  areas: Record<AgentArea, AreaRight>
  trash: boolean
  end: Lifetime
  budget: Money | null
}
// Members, roles and balances stay with people. Without its websites a program knows nothing.
export const areaChoices = (area: AgentArea): AreaRight[] =>
  area === 'team' ? ['off', 'read'] : area === 'sites' ? ['read', 'write'] : ['off', 'read', 'write']
const usual = (area: AgentArea, level: Level): AreaRight =>
  level === 'view' || area === 'team' ? 'read' : 'write'
const usualMoney: Money = {
  perPurchaseCents: usualBudget.perPurchaseCents,
  perPeriodCents: usualBudget.perPeriodCents,
  totalCents: usualBudget.totalCents,
  days: usualBudget.days,
}

const start = (level: Level) => ({
  level,
  areas: Object.fromEntries(
    AgentArea.options.map((area) => [area, usual(area, level)]),
  ) as Choice['areas'],
  trash: level !== 'view',
})
export const freshChoice = (level: Level, sites: string[]): Choice => ({
  ...start(level),
  sites,
  end: '',
  budget: level === 'buy' ? usualMoney : null,
})
// Another level starts its areas again. Websites and end stay.
export const withLevel = (choice: Choice, level: Level): Choice => ({
  ...choice,
  ...start(level),
  budget: level === 'buy' ? (choice.budget ?? usualMoney) : null,
})
// A new amount for 30 days brings the usual proportions along: three times as much in all
// and never more for one purchase than the usual step.
export function withBudget(choice: Choice, perPeriodCents: number): Choice {
  if (!perPeriodCents)
    return choice.level === 'buy' ? { ...choice, level: 'work', budget: null } : choice
  const base = choice.level === 'view' ? withLevel(choice, 'buy') : choice
  return {
    ...base,
    level: 'buy',
    budget: {
      days: choice.budget?.days ?? usualMoney.days,
      perPeriodCents: Cents.parse(perPeriodCents),
      totalCents: Cents.parse(perPeriodCents * 3),
      perPurchaseCents: Cents.parse(Math.min(usualMoney.perPurchaseCents, perPeriodCents)),
    },
  }
}
// An own amount while it is typed. Without a valid one the budget stays, but fits nowhere.
export const withOwnBudget = (choice: Choice, perPeriodCents: number): Choice =>
  perPeriodCents || !choice.budget
    ? withBudget(choice, perPeriodCents)
    : { ...choice, budget: { ...choice.budget, perPeriodCents: Cents.parse(0) } }
export const moneyFits = (money: Money | null) =>
  !money ||
  (money.perPurchaseCents > 0 &&
    money.perPurchaseCents <= money.perPeriodCents &&
    money.perPeriodCents <= money.totalCents)

export const changedAreas = ({ areas, level }: Choice) =>
  AgentArea.options.filter((area) => areas[area] !== usual(area, level))
export const changeCount = (choice: Choice) =>
  changedAreas(choice).length + (choice.trash === (choice.level !== 'view') ? 0 : 1)

// The right to buy without a budget only lets the program ask a person each time.
export function rightsOf({ level, areas, trash }: Choice): ConnectionRights {
  const full = presetRights(level === 'view' ? 'work' : 'buy')
  return Object.fromEntries(
    AgentArea.options.flatMap((area) => {
      if (areas[area] === 'off') return []
      if (areas[area] === 'read') return [[area, ['read']]]
      return [[area, (full[area] ?? []).filter((right) => trash || right !== 'delete')]]
    }),
  )
}
// The areas a budget covers. Without any there is nothing to buy.
export const groupsOf = ({ areas }: Choice) =>
  PurchaseGroup.options.filter((group) => areas[group] === 'write')

// The budget as the person agrees to it, with who pays at that moment.
export const agreed = (
  choice: Choice,
  payer: Pick<PurchasePayer, 'payer'> | undefined,
  language: ConfirmBudget['language'],
): ConfirmBudget | undefined =>
  choice.budget && payer
    ? {
        ...choice.budget,
        groups: groupsOf(choice),
        payer: payer.payer,
        language,
        confirmed: true,
      }
    : undefined

export function choiceOf(
  rights: ConnectionRights,
  sites: string[],
  budget: Money | null = null,
): Choice {
  const all = Object.values(rights).flat()
  const own = {
    sites,
    areas: Object.fromEntries(
      AgentArea.options.map((area) => {
        const list = rights[area]
        return [area, !list ? 'off' : list.some((right) => right !== 'read') ? 'write' : 'read']
      }),
    ) as Choice['areas'],
    trash: all.includes('delete'),
    end: '' as const,
  }
  if (budget) return { ...own, level: 'buy', budget }
  // The level that needs the fewest exceptions.
  const [view, work] = (['view', 'work'] as const).map((level) => ({ ...own, level, budget: null }))
  return changeCount(view!) <= changeCount(work!) ? view! : work!
}
// What the page calls a stored connection.
export const mayAsk = (rights: ConnectionRights) =>
  Object.values(rights).some((list) => list.includes('buy'))
