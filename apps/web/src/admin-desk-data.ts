import type { SymbolName } from '@crawlfoundry/ui'
import type { OperatorBoard, OperatorCauses } from '@crawlfoundry/contracts/operator-board'
import type { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import type { AdminProblem, AdminSection } from './admin-checks.ts'
import { causeId, causeTone, type Cause } from './admin-runs-data.ts'
import type { Label } from './messages.ts'

// ---------- What waits ----------
// Decisions are counted by the overview and listed by the page that owns them.
export type Queue = 'refunds' | 'paymentReviews' | 'signups' | 'giftReviews'
export type Notice = 'limit' | 'missing' | 'router' | 'welcome' | 'backlog'
type Offer = Extract<UpdateNotice, { target: string }>
export type Signal =
  | { kind: 'problem'; id: string; problem: AdminProblem }
  | { kind: 'cause'; id: string; cause: Cause }
  | { kind: 'notice'; id: string; notice: Notice; red: boolean }
  | { kind: 'update'; id: string; offer: Offer }
  | { kind: 'decisions'; id: string; queue: Queue; count: number }

export const notices = {
  limit: { icon: 'link', title: 'obLimitUsed', text: 'obLimitText', to: 'sales', act: 'obLimitChange' },
  missing: {
    icon: 'link',
    title: 'obLimitNone',
    text: 'obLimitNoneText',
    to: 'sales',
    act: 'obLimitSet',
  },
  router: {
    icon: 'plug',
    title: 'obRouterFull',
    text: 'obRouterText',
    to: 'providers',
    act: 'obToProviders',
  },
  welcome: {
    icon: 'star',
    title: 'obGiftsLow',
    text: 'obGiftsLowText',
    to: 'registration',
    act: 'obToRegistration',
  },
  backlog: { icon: 'jobs', title: 'obBacklog', text: 'obBacklogText', to: 'runs', act: 'obToRuns' },
} as const satisfies Record<
  Notice,
  { icon: SymbolName; title: Label; text: Label; to: AdminSection; act: Label }
>
export const queues = {
  refunds: { icon: 'wallet', title: 'obRefundsWait' },
  paymentReviews: { icon: 'wallet', title: 'obPaymentsWait' },
  signups: { icon: 'user', title: 'obSignupsWait' },
  giftReviews: { icon: 'star', title: 'obGiftsWait' },
} as const satisfies Record<Queue, { icon: SymbolName; title: Label }>

const same = (problems: readonly AdminProblem[], title: AdminProblem['title']) =>
  problems.some((problem) => problem.title === title)
// Runs that need somebody: a lost receipt, a job without a sign of life, a provider that
// takes no order. Everything else is explained on the page of the runs.
function waiting(causes: OperatorCauses | undefined, problems: readonly AdminProblem[]) {
  return (causes?.items ?? []).filter((cause) => {
    if (cause.state !== 'failed') return true
    if (causeTone(cause) !== 'red') return false
    // The provider itself is already in the list.
    return !(
      (cause.reason === 'balance' && same(problems, 'adProviderEmpty')) ||
      (cause.reason === 'provider_limit' && same(problems, 'adProviderKeyFull')) ||
      ((cause.reason === 'account' || cause.reason === 'access') && same(problems, 'adProviderAuth'))
    )
  })
}

// One list for all of it: first what holds up money or work, then the decisions, then what
// comes closer, then what can wait.
export function signals({
  problems,
  board,
  causes,
  update,
}: {
  problems: readonly AdminProblem[]
  board: OperatorBoard | undefined
  causes: OperatorCauses | undefined
  update: UpdateNotice | undefined
}): Signal[] {
  const attention = board?.attention
  const problem = (tone: AdminProblem['tone']) =>
    problems
      .filter((item) => item.tone === tone)
      .map((item): Signal => ({ kind: 'problem', id: item.id, problem: item }))
  const found = waiting(causes, problems)
  const cause = (red: boolean) =>
    found
      .filter((item) => (causeTone(item) === 'red') === red)
      .map((item): Signal => ({ kind: 'cause', id: causeId(item), cause: item }))
  const notice = (name: Notice, on: boolean | undefined, red = false): Signal[] =>
    on ? [{ kind: 'notice', id: name, notice: name, red }] : []
  const refused = attention?.connectRefused === true
  const decisions = (['refunds', 'paymentReviews', 'signups', 'giftReviews'] as const).flatMap(
    (queue): Signal[] => {
      const count = attention?.[queue] ?? 0
      return count > 0 ? [{ kind: 'decisions', id: queue, queue, count }] : []
    },
  )
  return [
    ...cause(true),
    ...problem('red'),
    ...notice('limit', refused, true),
    ...decisions,
    ...problem('amber'),
    ...cause(false),
    ...notice('limit', !refused && attention?.connectLow),
    ...notice('missing', attention?.connectMissing),
    ...notice(
      'router',
      attention?.openRouterRefused && !problems.some(({ id }) => id === 'openrouter-limit'),
    ),
    ...notice('backlog', (attention?.backlog ?? 0) > 0),
    ...notice('welcome', attention?.welcomeLow),
    ...(update && 'target' in update
      ? [{ kind: 'update', id: 'update', offer: update } satisfies Signal]
      : []),
  ]
}
export const signalCount = (list: readonly Signal[]) =>
  list.reduce((sum, item) => sum + (item.kind === 'decisions' ? item.count : 1), 0)
