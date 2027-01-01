import { type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loading, Notice, Button } from '@crawlfoundry/ui'
import { usePage, useSessionPage } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { OwnLimit } from './team-spending-request.tsx'
import { LoadProblem, ProblemReference, useCommand as useAction } from './evidence.tsx'

export function useSiteQuery<T>(
  key: readonly unknown[],
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
  // Data that the server still completes without a new revision of the website is read again.
  unfinished?: (data: T) => boolean,
) {
  const { site, generation } = usePage()
  return useQuery({
    queryKey: ['feature', generation, site.workspaceId, site.accessRevision, site.revision, ...key],
    queryFn: ({ signal }) => load(signal),
    enabled,
    // A new sort, page or filter of the same view keeps the previous rows until
    // the next ones arrive, so tables do not flash empty. Another view, part or
    // workspace never reuses them.
    placeholderData: (previous, before) =>
      before &&
      sameView(before.queryKey, [
        'feature',
        generation,
        site.workspaceId,
        site.accessRevision,
        site.revision,
        ...key,
      ])
        ? previous
        : undefined,
    refetchInterval: ({ state }) =>
      state.data !== undefined && unfinished?.(state.data) ? 5000 : false,
    gcTime: 0,
    retry: false,
  })
}
// For a list that is read page by page. The rows stay until the next ones of the same list are
// here. Without them the table gives way to a loading line, the page gets shorter and the browser
// moves it upwards.
export function keepRows(key: readonly unknown[]) {
  const list = (value: readonly unknown[]) =>
    JSON.stringify(value, (name, part: unknown) => (name === 'cursor' ? undefined : part))
  return <T,>(previous: T | undefined, before: { queryKey: readonly unknown[] } | undefined) =>
    before && list(before.queryKey) === list(key) ? previous : undefined
}
export function sameView(before: readonly unknown[], next: readonly unknown[]) {
  if (before.length !== next.length || next.length < 6) return false
  // Index 3 is the access to the site, which a command of this page may renew. Losing some of it
  // changes the generation at index 1. Index 4 is the site revision: rows of the previous run
  // may stand in briefly.
  const same = (i: number) => i === 3 || i === 4 || JSON.stringify(before[i]) === JSON.stringify(next[i])
  if (!next.slice(0, -1).every((_, i) => same(i))) return false
  const last = (value: unknown) =>
    value && typeof value === 'object' && 'part' in value ? value.part : value
  const a = before.at(-1)
  const b = next.at(-1)
  // The same view after a new revision: its rows and what is chosen in them stay.
  if (JSON.stringify(a) === JSON.stringify(b)) return true
  return typeof a === 'object' && typeof b === 'object' ? last(a) === last(b) : a === b
}
// `head`: a panel that holds a whole page shows the page head (title and tabs)
// while it loads or fails, so the head never leaves and only the content waits.
export function ResultPanel<T>({
  query,
  head,
  children,
}: {
  query: { isError: boolean; error: unknown; data?: T | undefined; refetch: () => Promise<unknown> }
  head?: ReactNode
  children: (value: T) => ReactNode
}) {
  const { t } = useSessionPage()
  if (query.isError)
    return (
      <>
        {head}
        <LoadProblem query={query} />
      </>
    )
  if (query.data === undefined)
    return (
      <>
        {head}
        <Loading label={t('loading')} />
      </>
    )
  return <>{children(query.data)}</>
}

// Works with and without a website, so the tools under /tools may use it too.
export function useCommand(scope?: string) {
  const { t } = useSessionPage()
  const { run, error, busy, dismiss, retry, retryable } = useAction(scope)
  // A closed sale refuses the same purchase again, so its window only offers the way out.
  const saleClosed = error instanceof RequestError && error.reason === 'sale_closed'
  const show = (close: () => void) =>
    error && retryable ? (
      <LoadProblem error={error} retry={retry} />
    ) : error ? (
      <OwnLimit error={error} close={dismiss}>
        <Notice
          alert
          tone="red"
          title={t(
            error instanceof RequestError && error.code === 'too_large'
              ? 'kwTooLarge'
              : errorLabel(error),
          )}
          description={
            error instanceof RequestError && error.id ? <ProblemReference error={error} /> : null
          }
          action={<Button onClick={close}>{t('close')}</Button>}
        />
      </OwnLimit>
    ) : null
  // Inside a purchase window. After a closed sale the button in the notice closes the window.
  const problemIn = (leave: () => void) =>
    show(() => {
      dismiss()
      if (saleClosed) leave()
    })
  return {
    run,
    pending: busy,
    retryable,
    priceProblem: error !== undefined && (
      <LoadProblem priceCheck error={error} {...(retryable && { retry })} />
    ),
    clear: dismiss,
    problem: show(dismiss),
    problemIn,
    saleClosed,
    error,
  }
}
