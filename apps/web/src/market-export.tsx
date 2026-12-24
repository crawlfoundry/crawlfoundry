import { useLayoutEffect, useRef, useState } from 'react'
import { Notice } from '@crawlfoundry/ui'
import { publishExport, type ExportPlan } from './market-export-data.ts'
import { useSessionPage } from './context.ts'
import { domainProfileApi } from './domain-profile-api.ts'
import { LoadProblem } from './evidence.tsx'

// Thrown by a list the server refuses to hand out as a file.
export class ExportDenied extends Error {}

type Prepare = (signal: AbortSignal) => Promise<ExportPlan>

// Permissions are per action and never cached. The request belongs to this
// selection and session only, including any pages read before the final check.
export function useMarketExport(scope?: unknown, refusal?: string) {
  const { data, site, t, generation, feed, path, search } = useSessionPage()
  const controller = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const key = JSON.stringify([path, search, site?.workspaceId, site?.accessRevision, generation, scope])
  function cancel() {
    controller.current?.abort()
    controller.current = null
    setFailure(undefined)
    setPending(false)
  }
  useLayoutEffect(() => {
    setFailure(undefined)
    setPending(false)
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [key])
  function run(output: ExportPlan | Prepare) {
    if (controller.current) return
    const request = new AbortController()
    controller.current = request
    const { signal } = request
    const active = () => !signal.aborted && feed.getSnapshot().generation === generation
    setFailure(undefined)
    setPending(true)
    async function perform() {
      const plan = typeof output === 'function' ? await output(signal) : output
      const sent = await publishExport(
        plan,
        active,
        async (check) =>
          !!site &&
          (await domainProfileApi(data.identity.session, site).checkExport(check, signal)).allowed,
      )
      if (!sent && active()) setFailure('denied')
    }
    perform()
      .catch((error: unknown) => {
        if (active()) setFailure(error instanceof ExportDenied ? 'denied' : error)
      })
      .finally(() => {
        if (controller.current === request) {
          controller.current = null
          setPending(false)
        }
      })
  }
  const problem =
    failure === 'denied' ? (
      <Notice alert tone="red" title={refusal ?? t('forbidden')} />
    ) : failure ? (
      <LoadProblem error={failure} />
    ) : null
  return { run, cancel, pending, problem }
}
