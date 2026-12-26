import { useState } from 'react'
import type { ConnectionBudget } from '@crawlfoundry/contracts/agent/budgets'
import type { Connection, ConnectionTargets } from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog } from '@crawlfoundry/ui'
import { announce } from './closure-api.ts'
import { limitText } from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import { euro } from './order-money-data.ts'
import { useProgramCommand, usePrograms } from './program-api.ts'
import { liveBudget, moneyOf, spent } from './program-budget.tsx'
import { agreed, choiceOf, groupsOf, moneyFits, rightsOf, type Money } from './program-choice.ts'
import { useMoneyApi } from './program-money-api.ts'
import {
  agreement,
  BudgetChoice,
  Levels,
  longestAgreement,
  type RightsProps,
} from './program-rights.tsx'
import { FineRow, Steady } from './program-sentence.tsx'

const day = 86400000
const amounts = ['perPurchaseCents', 'perPeriodCents', 'totalCents', 'days'] as const
const larger = (next: Money, now: Money) => amounts.some((key) => next[key] > now[key])
const smaller = (next: Money, now: Money) => amounts.some((key) => next[key] < now[key])

// Level, areas, websites and budget of one connection. Whatever allows more money is a new
// agreement with its wording, whatever allows less applies at once.
export function ChangeDialog({
  organization,
  connection,
  targets,
  money,
  close,
}: {
  organization: Organization
  connection: Connection
  targets: ConnectionTargets
  // Undefined while this installation sells nothing to programs.
  money: ConnectionBudget | undefined
  close: () => void
}) {
  const { t, locale } = useSessionPage()
  const { api } = usePrograms(organization)
  const { api: bank } = useMoneyApi(organization)
  const command = useProgramCommand('program-change')
  const [live] = useState(() => (money ? liveBudget(money) : null))
  const [before] = useState(() =>
    choiceOf(
      connection.rights,
      connection.sites.map(({ id }) => id),
      live && moneyOf(live),
    ),
  )
  const [choice, set] = useState(before)
  const customer = targets.organizations
    .flatMap(({ customers }) => customers)
    .find(({ customerId }) => customerId === connection.customerId)
  const sites = customer?.sites ?? connection.sites.map((s) => ({ ...s, displayName: null }))
  const canBuy = !!money
  const rights: RightsProps = {
    choice,
    set,
    name: connection.label,
    sites,
    canBuy,
    shell: { t, locale },
  }
  const chosen = sites.filter((s) => choice.sites.includes(s.id)).map((s) => s.id)
  const moved = chosen.slice().sort().join() !== before.sites.slice().sort().join()
  // Rights somebody set through the interface stay as they are until this page changes them.
  const other = JSON.stringify(rightsOf(choice)) !== JSON.stringify(rightsOf(before))
  const next = choice.budget
  const groups = groupsOf(choice)
  const added =
    chosen.some((id) => !live?.sites.some((s) => s.id === id)) ||
    groups.some((group) => !live?.groups.includes(group))
  // A new agreement: more money, more areas or websites, or somebody else pays now.
  const agree = !!next && (!live || live.state === 'resting' || larger(next, moneyOf(live)) || added)
  const less =
    !!next &&
    !!live &&
    !agree &&
    (smaller(next, moneyOf(live)) || live.groups.some((group) => !groups.includes(group)))
  const stop = !next && !!live
  const dirty = moved || other || agree || less || stop
  // A shorter budget ends earlier, counted from the day somebody agreed to it.
  const endsAt =
    live && next && next.days < moneyOf(live).days ? live.confirmedAt + next.days * day : live?.endsAt
  // The words of a new agreement, otherwise what stays of the one that already counts.
  const words =
    next && live && endsAt && !agree && moneyFits(next) && groups.length
      ? t('vaBudgetFacts', {
          each: limitText(next.perPurchaseCents, locale),
          used: euro(spent(live.total), locale),
          total: limitText(next.totalCents, locale),
          date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(endsAt),
        })
      : agreement(rights, money)
  async function save() {
    // Money goes first when it ends and last when it begins.
    if (stop) await bank.state(connection.id, { budgetId: live.id, action: 'end' })
    if (less)
      await bank.lower(connection.id, {
        budgetId: live.id,
        groups,
        perPurchaseCents: next.perPurchaseCents,
        perPeriodCents: next.perPeriodCents,
        totalCents: next.totalCents,
        ...(endsAt !== live.endsAt && { endsAt }),
      })
    if (moved || other)
      await api.change(connection.id, {
        ...(moved && { sites: chosen }),
        ...(other && { rights: rightsOf(choice) }),
      })
    if (agree && money) await bank.confirm(connection.id, agreed(choice, money, locale)!)
  }
  return (
    <Dialog title={t('vaMay', { program: connection.label })} close={close} closeLabel={t('close')}>
      <form
        className="va-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          command.run(save, () => {
            announce({ text: t('vaSaved') })
            close()
          })
        }}
      >
        <Levels {...rights} />
        {canBuy && (
          <div className="va-block">
            <h3>{t('vaBudget')}</h3>
            <BudgetChoice {...rights} />
          </div>
        )}
        <div className="va-rows">
          <FineRow {...rights} withEnd={false} withBudget={canBuy} />
        </div>
        {canBuy && (
          <p className="sub">
            <Steady spare={longestAgreement(rights, [money.payerName])}>{words}</Steady>
          </p>
        )}
        {command.problem}
        <div className="va-foot">
          <Button disabled={command.pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={command.pending ? 'loading' : undefined}
            disabled={
              command.pending ||
              !dirty ||
              !chosen.length ||
              !moneyFits(next) ||
              (!!next && !groups.length)
            }
          >
            {agree ? t('vaAllowUpTo', { amount: limitText(next.perPeriodCents, locale) }) : t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
