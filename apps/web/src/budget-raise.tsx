import { useContext, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import type { Organization, OrganizationChange } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Icon } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import {
  amountOf,
  budgetChange,
  budgetOf,
  monthOf,
  typed,
  type BudgetItem,
  type ShownLimit,
} from './budget-data.ts'
import { AmountField, readsBudgets } from './budget-parts.tsx'
import { PageContext, useSessionPage } from './context.ts'
import { overflows, useFit } from './paged.tsx'
import { limits } from './spending-limits.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { orgApi } from './organization-api.ts'
import { euro } from './order-money-data.ts'

type Scope = 'workspace' | 'customer' | 'daily' | 'organization' | 'installation' | 'member' | 'other'
function scopeOf({ scope, period }: PurchaseLimit): Scope {
  switch (scope) {
    case 'workspace':
    case 'customer':
    case 'member':
      return scope
    case 'organization':
      return period === 'daily' ? 'daily' : 'organization'
    case 'installation':
    case 'host':
      return 'installation'
    case 'grant':
    case 'person':
    case 'purchase':
      return 'other'
  }
}
// What this person may change so that exactly this purchase fits.
type Raise = {
  currentCents: number
  neededCents: number
  ceilingCents: number | null
  revision: number
  // The same limit after somebody else changed something in the organization.
  again: () => Promise<{ currentCents: number | null; revision: number }>
  change: (cents: number) => OrganizationChange
}

// The budget of a client or website behind a limit, for people who may read budgets.
function useItem(org: Organization | undefined, scope: Scope, site: string | undefined) {
  const { data, generation } = useSessionPage()
  const kind = scope === 'workspace' || scope === 'customer' ? scope : undefined
  return useQuery({
    queryKey: [
      'budget-item',
      generation,
      org?.organizationId,
      org?.accessRevision,
      org?.revision,
    ].concat(kind, site),
    enabled: !!org && !!kind && !!site && readsBudgets(org),
    queryFn: async ({ signal }) => {
      const api = orgApi(data.identity.session, org!)
      const [budgets, view] = await Promise.all([api.budgets(signal), api.view(signal)])
      const target =
        kind === 'workspace' ? site : view.sites.find((own) => own.workspaceId === site)?.customerId
      const item = target && budgetOf(budgets, kind!, target)
      return item ? { ...item, revision: budgets.revision } : null
    },
    retry: false,
    gcTime: 0,
  })
}

function useRaise(
  org: Organization | undefined,
  { raise, scope, period, canRaise, unjudged }: ShownLimit,
  needed: number,
  item: ReturnType<typeof useItem>,
) {
  const { data, generation } = useSessionPage()
  const open = !!org && !raise && !!unjudged
  const may = org?.role === 'owner' || (org?.role === 'admin' && period === 'monthly')
  const own = open && scope === 'organization' && (canRaise || may)
  const api = org && orgApi(data.identity.session, org)
  const row = async (signal: AbortSignal) => {
    const { daily, monthly } = limits(await api!.funds(signal))
    return (period === 'daily' ? daily : monthly) ?? null
  }
  const query = useQuery({
    queryKey: ['raise', generation, org?.organizationId, org?.accessRevision, org?.revision, period],
    enabled: own,
    queryFn: ({ signal }) => row(signal),
    retry: false,
    gcTime: 0,
  })
  const whole: Pick<Raise, 'again' | 'change'> = {
    async again() {
      const view = await api!.view(AbortSignal.timeout(20_000))
      const now = await row(AbortSignal.timeout(20_000))
      return { currentCents: now?.maximum ?? null, revision: view.organization.revision }
    },
    change: (maximumCents) => ({
      action: period === 'daily' ? 'dailyLimit' : 'monthlyLimit',
      maximumCents,
    }),
  }
  const part = (target: Pick<BudgetItem, 'kind' | 'target'>): typeof whole => ({
    async again() {
      const now = await api!.budgets(AbortSignal.timeout(20_000))
      const found = budgetOf(now, target.kind, target.target)
      return { currentCents: found?.maximumCents ?? null, revision: now.revision }
    },
    change: (cents) => budgetChange(target, cents),
  })
  function known(): Raise | undefined {
    if (!org) return undefined
    if (raise) {
      const { budgetKind: kind, target } = raise
      return { ...raise, ...(kind === 'organization' ? whole : part({ kind, target })) }
    }
    if (own && query.data) {
      const { maximum, consumed, reserved } = query.data
      return {
        ...whole,
        currentCents: maximum,
        neededCents: consumed + reserved + needed,
        ceilingCents: null,
        revision: org.revision,
      }
    }
    const budget = open ? item.data : undefined
    if (!budget?.canChange || budget.maximumCents === null || budget.usedCents === null) return undefined
    return {
      ...part(budget),
      currentCents: budget.maximumCents,
      neededCents: budget.usedCents + needed,
      ceilingCents: budget.ceilingCents,
      revision: budget.revision,
    }
  }
  return { result: known(), pending: open && (own ? query : item).isLoading }
}
const whoRaises: Record<Exclude<Scope, 'member'>, Label> = {
  workspace: 'buCanSite',
  customer: 'buCanClient',
  daily: 'buCanOwner',
  organization: 'buCanAdmin',
  installation: 'buCanHost',
  other: 'buCanOther',
}
// By name, if this person may see the names.
function whoMay(t: Translate, scope: keyof typeof whoRaises, managers: BudgetItem['managers'] = null) {
  if (!managers?.names.length) return t(whoRaises[scope])
  const count = managers.count - managers.names.length
  return t(count > 0 ? 'buCanMore' : 'buCan', { names: managers.names.join(', '), count })
}

// Raising and buying are two clicks. What was raised stays on screen while the new price
// replaces the form it was raised in, so it waits beside the queries for a few minutes.
type Raised = { scope: Scope; period: string; cents: number; rest: number }
const raisedKey = (site: string | undefined, needed: number) => ['budget-raised', site, needed]
export function BudgetRaised({
  needed,
  workspaceId,
}: {
  needed: number
  workspaceId?: string | undefined
}) {
  const { t, locale } = useSessionPage()
  const page = useContext(PageContext)
  const site = workspaceId ?? page?.site.workspaceId
  const queries = useQueryClient()
  // Only this window says so. The next purchase at the same price starts without it.
  useEffect(
    () => () => queries.removeQueries({ queryKey: raisedKey(site, needed) }),
    [queries, site, needed],
  )
  const { scope, period, cents, rest } = queries.getQueryData<Raised>(raisedKey(site, needed)) ?? {}
  if (!scope || cents === undefined || rest === undefined) return null
  return (
    <div className="bu-short" data-done="" role="status">
      <Icon name="done" />
      <div>
        <strong>{t('buEnough')}</strong>
        <span>
          {t('buEnoughFor', {
            amount: euro(cents, locale),
            rest: euro(rest, locale),
            scope,
            period: period ?? '',
          })}
        </span>
      </div>
    </div>
  )
}

function shortOf(scope: Scope, rest: number | null, missing: string | undefined, t: Translate) {
  const named = scope !== 'installation' && scope !== 'member' && scope !== 'other'
  if (named && rest === 0) return t('buEmpty', { scope })
  if (named && missing) return t('buShort', { scope, amount: missing })
  return t('buTight', { scope })
}

function restOf(cents: number, period: string, t: Translate, locale: Locale) {
  const rest = euro(cents, locale)
  if (period === 'daily') return t('buRestToday', { rest })
  if (period === 'monthly') return t('buRest', { rest, date: monthOf(null, locale).next })
  return t('buRestOnly', { rest })
}

// The purchase does not fit into a limit: what is missing and, in the same place, the way on.
export function BudgetShort({
  organization: org,
  limit,
  needed,
  raised,
  workspaceId,
}: {
  organization: Organization | undefined
  limit: ShownLimit
  needed: number
  // The website that buys, when it is not the one on screen.
  workspaceId?: string | undefined
  // Reads the price again. The purchase itself stays a click of its own.
  raised: () => unknown
}) {
  const { t, locale } = useSessionPage()
  const page = useContext(PageContext)
  const site = workspaceId ?? page?.site.workspaceId
  const scope = scopeOf(limit)
  const item = useItem(limit.raise ? undefined : org, scope, site)
  const { result: raise, pending } = useRaise(org, limit, needed, item)
  const top = raise?.ceilingCents ?? item.data?.ceilingCents ?? null
  const used = item.data?.usedCents ?? null
  const needs = raise?.neededCents ?? (used === null ? null : used + needed)
  const capped = top !== null && needs !== null && needs > top ? top : null
  const open = raise && capped === null
  const rest = limit.remainingCents
  const missing = raise
    ? raise.neededCents - raise.currentCents
    : rest === null
      ? null
      : Math.max(0, needed - rest)
  const money = (cents: number) => euro(cents, locale)
  const box = useRef<HTMLDivElement>(null)
  // Where a window has no room for the form, it gets a page of the same window.
  const [apart, part] = useState(false)
  const [raising, show] = useState(false)
  useFit(
    box,
    () => {
      const dialog = box.current?.closest('dialog')
      // The price gives way first (PurchaseFacts).
      if (!apart && overflows(dialog) && !dialog?.querySelector('[data-whole]')) part(true)
    },
    () => !raising && part(false),
  )
  const title = shortOf(scope, rest, missing ? money(missing) : undefined, t)
  const left = rest === null ? !raise && t('buHidden') : restOf(rest, limit.period, t, locale)
  const form = (open || pending) && (
    <RaiseForm
      key={raise ? 'ready' : 'wait'}
      org={org!}
      raise={raise}
      scope={scope}
      period={limit.period}
      site={site}
      needed={needed}
      raised={raised}
    />
  )
  return (
    <div className="bu-short" role="group" aria-label={t('buTight', { scope })} ref={box}>
      <Icon name="pause" />
      <div>
        <strong>{title}</strong>
        <span>{left}</span>
        {!open && !pending && (
          <span>
            {capped !== null
              ? t(org?.role === 'member' ? 'buAtCeiling' : 'buAtOwnCeiling', { amount: money(capped) })
              : limit.canRaise
                ? t('buOtherShort')
                : scope !== 'member' && whoMay(t, scope, item.data?.managers)}
          </span>
        )}
      </div>
      {form && apart ? (
        <Button variant="primary" disabled={!raise} onClick={() => show(true)}>
          {t('buRaise')}
        </Button>
      ) : (
        form
      )}
      {form && raising && (
        <Dialog title={title} close={() => show(false)} closeLabel={t('close')}>
          <div className="stack bu-alone">
            <p>{left}</p>
            {form}
          </div>
        </Dialog>
      )}
    </div>
  )
}

function RaiseForm({
  org,
  raise,
  scope,
  period,
  site,
  needed,
  raised,
}: {
  org: Organization
  raise: Raise | undefined
  scope: Scope
  period: string
  site: string | undefined
  needed: number
  raised: () => unknown
}) {
  const { t, locale, data, feed } = useSessionPage()
  const queries = useQueryClient()
  const form = useRef<HTMLDivElement>(null)
  // Saved or left behind for another way on: nothing is lost here when the window closes.
  useEffect(() => {
    const field = form.current?.querySelector('input')
    return () => field?.setAttribute('data-kept', '')
  }, [])
  // Whole euros, unless the ceiling lies in between.
  const suggestion = raise
    ? Math.min(Math.ceil(raise.neededCents / 100) * 100, raise.ceilingCents ?? Infinity)
    : null
  const [text, write] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Label>()
  // Somebody else was faster. The new price already counts with their amount.
  const [late, setLate] = useState(false)
  useEffect(() => write(undefined), [raise?.currentCents])
  const shown = text ?? typed(suggestion, locale)
  const cents = amountOf(shown)
  const money = (value: number) => euro(value, locale)
  const least = raise?.neededCents ?? 0
  const top = raise?.ceilingCents ?? null
  const bad = cents == null || cents < least || (top !== null && cents > top)
  async function save() {
    if (busy || bad || !raise || cents == null) return
    setBusy(true)
    setProblem(undefined)
    setLate(false)
    const send = (revision: number) =>
      orgApi(data.identity.session, { ...org, revision }).change(raise.change(cents))
    try {
      const done = await feed.own(async () => {
        try {
          await send(raise.revision)
        } catch (error) {
          // The revision belongs to the whole organization. Only another amount is a conflict.
          if (!(error instanceof RequestError && error.code === 'conflict' && !error.reason)) throw error
          const now = await raise.again()
          if (now.currentCents !== raise.currentCents) return false
          await send(now.revision)
        }
        return true
      })
      if (done) {
        form.current?.querySelector('input')?.setAttribute('data-kept', '')
        queries.setQueryData<Raised>(raisedKey(site, needed), {
          ...{ scope, period, cents },
          rest: cents - raise.neededCents,
        })
      } else setLate(true)
      queries.invalidateQueries({ queryKey: ['budgets'] }).catch(() => undefined)
      await raised()
    } catch (error) {
      setProblem(
        error instanceof RequestError && error.code === 'limit_reached'
          ? 'buAboveOther'
          : errorLabel(error),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    // No form of its own: the purchase around it may be one, and Enter here must never buy.
    <div
      className="bu-raise"
      ref={form}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
        event.preventDefault()
        save().catch(feed.fail)
      }}
    >
      <div>
        <AmountField
          label={t(scope === 'workspace' || scope === 'customer' ? 'buNew' : 'buNewLimit')}
          hideLabel={false}
          text={shown}
          change={(value) => {
            write(value)
            setProblem(undefined)
            setLate(false)
          }}
          bad={!!raise && bad}
          disabled={busy || !raise}
        />
        <Button
          variant="primary"
          disabled={busy || !raise || bad}
          onClick={() => {
            save().catch(feed.fail)
          }}
        >
          {t('buRaise')}
        </Button>
      </div>
      <small role={problem || late ? 'alert' : 'status'} data-bad={problem || late || bad || undefined}>
        {!raise
          ? t('loading')
          : problem
            ? t(problem)
            : late
              ? t('buLate', { amount: money(raise.currentCents) })
              : cents == null
                ? t('buInvalid')
                : cents < least
                  ? t('buLeast', { amount: money(least) })
                  : bad
                    ? t('buAboveCeiling', { amount: money(top ?? 0) })
                    : t('buBefore', { amount: money(raise.currentCents), period })}
      </small>
    </div>
  )
}

export function LessButton({
  count,
  price,
  choose,
  disabled = false,
}: {
  count: number
  // Only a price the server already named for exactly this many.
  price?: number | undefined
  choose: () => void
  disabled?: boolean
}) {
  const { t, locale } = useSessionPage()
  if (count < 1) return null
  return (
    <Button disabled={disabled} title={t('buLessTip', { count })} onClick={choose}>
      {price === undefined
        ? t('buLess', { count })
        : t('buLessFor', { count, price: euro(price, locale) })}
    </Button>
  )
}
// After that choice: how many are left and the way back.
export function LessNote({ count, all, back }: { count: number; all: number; back: () => void }) {
  const { t } = useSessionPage()
  return (
    <div className="bu-short" data-done="" role="status">
      <Icon name="done" />
      <div>
        <strong>{t('buFits', { count, all })}</strong>
        <span>{t('buFitsTip')}</span>
        <Button variant="link" onClick={back}>
          {t('buAll', { all })}
        </Button>
      </div>
    </div>
  )
}
