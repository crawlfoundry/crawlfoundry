import { type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loading, Notice, Button } from '@crawlfoundry/ui'
import { usePage, useSessionPage } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { LoadProblem, useCommand as useAction } from './evidence.tsx'

export function useSiteQuery<T>(
  key: readonly unknown[],
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const { site, generation } = usePage()
  return useQuery({
    queryKey: ['feature', generation, site.workspaceId, site.accessRevision, site.revision, ...key],
    queryFn: ({ signal }) => load(signal),
    enabled,
    gcTime: 0,
    retry: false,
  })
}
export function ResultPanel<T>({
  query,
  children,
}: {
  query: { isError: boolean; error: unknown; data?: T | undefined; refetch: () => Promise<unknown> }
  children: (value: T) => ReactNode
}) {
  const { t } = useSessionPage()
  if (query.isError)
    return (
      <LoadProblem
        error={query.error}
        retry={() => {
          query.refetch().catch(() => undefined)
        }}
      />
    )
  if (query.data === undefined) return <Loading label={t('loading')} />
  return <>{children(query.data)}</>
}

export function useCommand(scope?: string) {
  const { t } = usePage()
  const { run, error, busy, dismiss, retry, retryable } = useAction(scope)
  const problem =
    error && retryable ? (
      <LoadProblem error={error} retry={retry} />
    ) : error ? (
      <Notice
        alert
        tone="red"
        title={t(
          error instanceof RequestError && error.code === 'too_large' ? 'kwTooLarge' : errorLabel(error),
        )}
        action={<Button onClick={dismiss}>{t('close')}</Button>}
      />
    ) : null
  return { run, pending: busy, retryable, clear: dismiss, problem }
}
