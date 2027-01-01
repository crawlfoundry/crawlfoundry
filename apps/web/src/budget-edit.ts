import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type {
  ClientBudgets,
  Organization,
  OrganizationChange,
} from '@crawlfoundry/contracts/organization'
import { errorLabel, RequestError } from './api.ts'
import { budgetOf, changesFor, typed, type BudgetItem, type Verdict } from './budget-data.ts'
import { announce } from './closure-api.ts'
import { useSessionPage } from './context.ts'
import { orgApi } from './organization-api.ts'
import { euro } from './order-money-data.ts'

type Draft = { seen: BudgetItem; text: string; top: string }
const same = (a: BudgetItem | undefined, b: BudgetItem) =>
  a?.maximumCents === b.maximumCents && a.ceilingCents === b.ceilingCents
// The revision belongs to the whole organization, so another change of it is no conflict here.
const outdated = (error: unknown) =>
  error instanceof RequestError && error.code === 'conflict' && !error.reason

// One budget open at a time, in its own line.
export function useBudgetEdit(o: Organization, budgets: ClientBudgets) {
  const { t, locale, data, feed } = useSessionPage()
  const queries = useQueryClient()
  const [draft, setDraft] = useState<Draft>()
  // A line was just closed, so the keyboard goes back to its pencil.
  const [closed, setClosed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Verdict['say']>()
  const api = (revision = o.revision) => orgApi(data.identity.session, { ...o, revision })
  const fresh = () => api().budgets(AbortSignal.timeout(20_000))
  const money = (cents: number) => euro(cents, locale)

  async function send(changes: OrganizationChange[], revision: number) {
    for (const [index, change] of changes.entries())
      await api(index ? (await fresh()).revision : revision).change(change)
  }
  // Applies the change to the values the person saw, or answers with what stands there instead.
  async function apply(seen: BudgetItem, cents: number | null, ceiling: number | null) {
    const changes = changesFor(seen, cents, ceiling)
    return feed.own(async () => {
      const current = budgetOf(budgets, seen.kind, seen.target)
      if (!same(current, seen)) return current ?? null
      try {
        await send(changes, budgets.revision)
      } catch (error) {
        if (!outdated(error)) throw error
        const now = await fresh()
        const item = budgetOf(now, seen.kind, seen.target)
        if (!item || !same(item, seen)) return item ?? null
        await send(changes, now.revision)
      }
      return undefined
    })
  }
  const renew = () => queries.invalidateQueries({ queryKey: ['budgets'] })

  function saved(before: BudgetItem, cents: number | null, ceiling: number | null) {
    announce({
      text: cents === null ? t('buLifted') : t('buSaved', { amount: money(cents) }),
      act: {
        text: t('arcUndo'),
        run: async () => {
          const now = await fresh()
          const item = budgetOf(now, before.kind, before.target)
          if (item?.maximumCents !== cents || item.ceilingCents !== ceiling)
            return announce({ text: t('buUndoLate') })
          await feed.own(() =>
            send(changesFor(item, before.maximumCents, before.ceilingCents), now.revision),
          )
          await renew()
          announce({ text: t('buUndone') })
        },
      },
    })
  }

  async function submit(seen: BudgetItem, cents: number | null, ceiling = seen.ceilingCents) {
    if (busy) return
    setBusy(true)
    setProblem(undefined)
    try {
      const late = await apply(seen, cents, ceiling)
      await renew()
      if (late === undefined) {
        setDraft(undefined)
        setClosed(true)
        saved(seen, cents, ceiling)
      } else {
        // The next click saves over the value the person knows by now.
        if (late) setDraft((open) => open && { ...open, seen: late })
        setProblem(
          late?.maximumCents == null
            ? ['buConflictNone']
            : ['buConflict', { amount: money(late.maximumCents) }],
        )
      }
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unauthorized') return feed.fail(error)
      const held = error instanceof RequestError && error.reason === 'budget_held'
      const now = held ? await fresh().catch(() => undefined) : undefined
      const item = now && budgetOf(now, seen.kind, seen.target)
      setProblem(
        item?.reservedCents != null
          ? ['buBelowHeld', { held: money(item.reservedCents) }]
          : [
              error instanceof RequestError && error.code === 'limit_reached'
                ? 'buAboveOther'
                : errorLabel(error),
            ],
      )
    } finally {
      setBusy(false)
    }
  }
  const change = (patch: Partial<Draft>) => {
    setProblem(undefined)
    setDraft((open) => open && { ...open, ...patch })
  }
  return {
    draft,
    closed,
    busy,
    problem,
    begin(item: BudgetItem) {
      setProblem(undefined)
      setDraft({
        seen: item,
        text: typed(item.maximumCents, locale),
        top: typed(item.ceilingCents, locale),
      })
    },
    write: (text: string) => change({ text }),
    limit: (top: string) => change({ top }),
    stop: () => {
      if (busy) return
      setDraft(undefined)
      setClosed(true)
    },
    submit: (seen: BudgetItem, cents: number | null, ceiling?: number | null) => {
      submit(seen, cents, ceiling).catch(feed.fail)
    },
  }
}
export type BudgetEdit = ReturnType<typeof useBudgetEdit>
