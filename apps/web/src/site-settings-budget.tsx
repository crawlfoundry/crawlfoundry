import { useQuery } from '@tanstack/react-query'
import {
  canAdminister,
  type ClientBudgets,
  type Organization,
} from '@crawlfoundry/contracts/organization'
import { amountOf, budgetOf, freeOf, levelOf, monthOf, spentOf, verdictOf } from './budget-data.ts'
import { useBudgetEdit } from './budget-edit.ts'
import { AmountField, BudgetMeter, Hint, useBudgets } from './budget-parts.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { orgApi } from './organization-api.ts'
import { euro } from './order-money-data.ts'
import { DetailRow, OpenRow, Pencil } from './site-settings-rows.tsx'

// What this website may cost per month. Its client is where the other budgets stand.
export function BudgetRow({ org }: { org: Organization }) {
  const { t } = usePage()
  const query = useBudgets(org)
  if (query.data && !query.isError) return <Budget org={org} budgets={query.data} />
  return (
    <DetailRow
      label={t('buMonthly')}
      value={query.isError ? <LoadProblem query={query} /> : <span className="sub">{t('loading')}</span>}
    />
  )
}

function Budget({ org, budgets }: { org: Organization; budgets: ClientBudgets }) {
  const { t, locale, site, data, generation } = usePage()
  const edit = useBudgetEdit(org, budgets)
  const item = budgetOf(budgets, 'workspace', site.workspaceId)
  // The budget of its client caps the one of the website.
  const view = useQuery({
    queryKey: ['site-client', generation, site.workspaceId, org.accessRevision, org.revision],
    queryFn: ({ signal }) => orgApi(data.identity.session, org).view(signal),
    retry: false,
    gcTime: 0,
  })
  const label = t('buMonthly')
  const client = view.data?.sites.find((own) => own.workspaceId === site.workspaceId)?.customerId
  const month = monthOf(budgets.zone, locale)
  const money = (cents: number) => euro(cents, locale)
  const admin = canAdminister(org)
  if (!item || (!admin && !item.canChange)) return null
  const { draft, problem } = edit
  if (draft) {
    const ceiling = admin ? amountOf(draft.top) : item.ceilingCents
    const verdict = verdictOf(item, draft.text, {
      client: client ? budgetOf(budgets, 'customer', client)?.maximumCents : undefined,
      alone: !client,
      ...{ ceiling, month, locale },
      admin,
    })
    const { cents } = verdict
    return (
      <OpenRow
        label={label}
        busy={edit.busy}
        blocked={verdict.bad || (cents === item.maximumCents && ceiling === item.ceilingCents)}
        error={undefined}
        save={() => cents !== undefined && edit.submit(draft.seen, cents, ceiling ?? null)}
        close={edit.stop}
        reload={edit.stop}
      >
        <AmountField
          label={label}
          text={draft.text}
          change={edit.write}
          placeholder={t('buWithout')}
          bad={verdict.bad}
        />
        {admin ? (
          <span className="bu-ceiling">
            <span className="bu-note">
              <Hint tip={t('buCeilingTip')}>{t('buCeiling')}</Hint>
            </span>
            <AmountField
              label={t('buCeiling')}
              text={draft.top}
              change={edit.limit}
              placeholder={t('buNoCeiling')}
            />
          </span>
        ) : (
          item.ceilingCents !== null &&
          !verdict.bad && (
            <p className="bu-note">{t('buAboveCeiling', { amount: money(item.ceilingCents) })}</p>
          )
        )}
        <p
          className="bu-note"
          role={problem ? 'alert' : 'status'}
          data-bad={problem || verdict.bad || undefined}
        >
          {t(...(problem ?? verdict.say))}
        </p>
      </OpenRow>
    )
  }
  const used = spentOf(item)
  const free = freeOf(item)
  const level = levelOf(item)
  const spent = used !== null && (
    <span className="sub">
      {t('buUsedLine', { used: money(used) })}
      {!!item.reservedCents && (
        <>
          {', '}
          <Hint tip={t('buHeldTip')}>{t('buHeldLine', { held: money(item.reservedCents) })}</Hint>
        </>
      )}
    </span>
  )
  return (
    <DetailRow
      back={edit.closed}
      label={label}
      value={
        <span className="bu-value">
          {item.maximumCents !== null ? money(item.maximumCents) : t(client ? 'buLikeClient' : 'buNone')}
          {spent}
        </span>
      }
      hint={
        used === null
          ? t('buUnknown')
          : free !== null && (
              <span className="bu-line">
                <BudgetMeter {...{ item, level, t, locale }} />
                <span>
                  <b className="bu-left" data-level={level}>
                    {t('buFreeLine', { free: money(free) })}
                  </b>
                  {'. '}
                  {level === 'full' ? (
                    <>
                      {t('buPaused', { date: month.next })} {t('buFreeRuns')}
                    </>
                  ) : (
                    <Hint tip={t('buAfterTip', { date: month.next })}>
                      {t('buAfter', { date: month.next })}
                    </Hint>
                  )}
                </span>
              </span>
            )
      }
      action={item.canChange && <Pencil label={label} begin={() => edit.begin(item)} />}
    />
  )
}
