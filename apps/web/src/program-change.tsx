import { useEffect, useState, type ReactNode } from 'react'
import type { ConnectionBudget } from '@crawlfoundry/contracts/agent/budgets'
import type { Connection } from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Loading } from '@crawlfoundry/ui'
import { when } from './agents-labels.ts'
import { announce } from './closure-api.ts'
import { limitText } from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import { euro } from './order-money-data.ts'
import { usePrograms } from './program-api.ts'
import { useProgramCommand } from './program-command.tsx'
import { liveBudget, moneyOf, spent } from './program-budget.tsx'
import { agreed, choiceOf, groupsOf, moneyFits, rightsOf, type Money } from './program-choice.ts'
import { useBudget, useMoneyApi } from './program-money-api.ts'
import type { Client, Reach } from './program-reach.ts'
import { ReachField } from './program-reach-picker.tsx'
import {
  Agreement,
  agreement,
  FineRow,
  RightsFields,
  rightsFit,
  type RightsProps,
} from './program-rights.tsx'

const day = 86400000
const amounts = ['perPurchaseCents', 'perPeriodCents', 'totalCents', 'days'] as const
const larger = (next: Money, now: Money) => amounts.some((key) => next[key] > now[key])
const smaller = (next: Money, now: Money) => amounts.some((key) => next[key] < now[key])

type Props = {
  organization: Organization
  connection: Connection
  tree: readonly Client[]
  reach: Reach
  openReach: () => void
  // Its page with everything it did. Left out where that page is open already.
  activity?: (() => void) | undefined
  cut: () => void
  close: () => void
}
// Reach, rights and budget of one connection. Whatever allows more money is a new agreement
// with its wording, whatever allows less applies at once.
export function RightsDialog({ children, ...props }: Props & { children?: ReactNode }) {
  const { t } = useSessionPage()
  const budget = useBudget(props.organization, props.connection.id)
  // What is back to what counts already is lost by nobody.
  const [dirty, touch] = useState(false)
  return (
    <Dialog title={props.connection.label} close={props.close} closeLabel={t('close')} settled={!dirty}>
      <div className="va-rights">
        {budget.isPending ? (
          <Loading label={t('loading')} />
        ) : (
          <Rights {...props} money={budget.data} touch={touch} />
        )}
      </div>
      {children}
    </Dialog>
  )
}

function Rights({
  organization,
  connection,
  tree,
  reach,
  openReach,
  activity,
  cut,
  close,
  money,
  touch,
}: Props & {
  touch: (dirty: boolean) => void
  // Undefined while this installation sells nothing to programs.
  money: ConnectionBudget | undefined
}) {
  const { t, locale } = useSessionPage()
  const { api } = usePrograms(organization)
  const { api: bank } = useMoneyApi(organization)
  const command = useProgramCommand('program-change')
  const live = money ? liveBudget(money) : null
  const [before] = useState(() => choiceOf(connection.rights, live && moneyOf(live)))
  const [choice, set] = useState(before)
  const [wider, widen] = useState(false)
  const rights: RightsProps = {
    choice,
    set,
    name: connection.label,
    canBuy: !!money,
    shell: { t, locale },
  }
  const sites = connection.sites.map(({ id }) => id)
  const covered = live ? sites.filter((id) => live.sites.some((s) => s.id === id)).length : 0
  const narrow = !!live && covered < sites.length
  // Rights somebody set through the interface stay as they are until this page changes them.
  const other = JSON.stringify(rightsOf(choice)) !== JSON.stringify(rightsOf(before))
  const next = choice.budget
  const groups = groupsOf(choice)
  // A new agreement: more money, more areas or websites, or somebody else pays now.
  const agree =
    !!next &&
    (!live ||
      wider ||
      live.state === 'resting' ||
      larger(next, moneyOf(live)) ||
      groups.some((group) => !live.groups.includes(group)))
  const less =
    !!next &&
    !!live &&
    !agree &&
    (smaller(next, moneyOf(live)) || live.groups.some((group) => !groups.includes(group)))
  const stop = !next && !!live
  const dirty = other || agree || less || stop
  useEffect(() => touch(dirty), [touch, dirty])
  // A shorter budget ends earlier, counted from the day somebody agreed to it.
  const endsAt =
    live && next && next.days < moneyOf(live).days ? live.confirmedAt + next.days * day : live?.endsAt
  const date = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  // The words of a new agreement, otherwise what stays of the one that already counts.
  const words =
    next && live && endsAt && !agree && moneyFits(next) && groups.length
      ? t('vaBudgetFacts', {
          each: limitText(next.perPurchaseCents, locale),
          used: euro(spent(live.total), locale),
          total: limitText(next.totalCents, locale),
          date: date(endsAt),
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
    if (other) await api.change(connection.id, { rights: rightsOf(choice) })
    // The websites as they stand here. If they changed meanwhile, the server refuses.
    if (agree && money) await bank.confirm(connection.id, agreed(choice, money, sites, locale)!)
  }
  return (
    <form
      className="stack compact"
      onSubmit={(event) => {
        event.preventDefault()
        if (command.pending || !dirty || !rightsFit(choice)) return
        command.run(save, () => {
          announce({ text: t('vaSaved') })
          close()
        })
      }}
    >
      <ReachField tree={tree} reach={reach} shell={{ t, locale }} open={openReach} />
      <RightsFields {...rights} />
      <div className="va-rows">
        <FineRow {...rights} />
      </div>
      {narrow && next && (
        <p className="va-narrow-budget" role="status">
          <span>
            {t(wider ? 'vaWiderOn' : 'vaNarrow', {
              count: covered,
              of: sites.length,
              program: connection.label,
            })}
          </span>
          <Button variant="link" onClick={() => widen(!wider)}>
            {t(wider ? 'vaWiderOff' : 'vaWider')}
          </Button>
        </p>
      )}
      <Agreement
        {...rights}
        payer={money}
        names={[money?.payerName ?? organization.name]}
        text={words}
      />
      {command.problem ?? <Facts connection={connection} activity={activity} />}
      <div className="actions end">
        <Button className="closure-danger va-first" disabled={command.pending} onClick={cut}>
          {t(connection.client ? 'vaCutHere' : 'vaRevokeHere')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          icon={command.pending ? 'loading' : undefined}
          disabled={command.pending || !dirty || !rightsFit(choice)}
        >
          {agree ? t('vaAllowUpTo', { amount: limitText(next.perPeriodCents, locale) }) : t('save')}
        </Button>
      </div>
    </form>
  )
}

// When it was last used and until when it lives.
function Facts({ connection, activity }: Pick<Props, 'connection' | 'activity'>) {
  const { t, locale } = useSessionPage()
  const { client, createdAt, expiresAt, lastUsed } = connection
  const date = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  return (
    <dl className="va-short">
      <div>
        <dt>{t('vaLastUsed')}</dt>
        <dd>{lastUsed === null ? t('vaNever_used') : when(t, locale, lastUsed)}</dd>
      </div>
      <div>
        <dt>{t(client ? 'vaSince' : 'vaCreated')}</dt>
        <dd>{date(createdAt)}</dd>
      </div>
      {expiresAt !== null && (
        <div>
          <dt>{t('vaEnds')}</dt>
          <dd>{date(expiresAt)}</dd>
        </div>
      )}
      {activity && (
        <div>
          <dt>{t('vaActivity')}</dt>
          <dd>
            <Button variant="link" onClick={activity}>
              {t('vaShowActivity')}
            </Button>
          </dd>
        </div>
      )}
    </dl>
  )
}
