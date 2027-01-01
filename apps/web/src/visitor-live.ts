import { useEffect, useEffectEvent, useState } from 'react'
import type { Connection, VisitorResult } from '@crawlfoundry/contracts/sources'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'

type Reading = { scope: string; data?: VisitorResult; status: 'ready' | 'paused' | 'error' | 'revoked' }
export function useVisitorLive(scope: string, source: Connection | undefined, enabled: boolean) {
  const { client, generation, feed } = usePage()
  const [state, set] = useState<Reading>()
  const id = source?.id,
    fetchedAt = source?.fetchedAt
  const paired = source?.target === 'connect'
  const active =
    enabled &&
    !source?.restored &&
    !(paired && source.failure === 'access') &&
    (source?.provider === 'tracking' || source?.provider === 'umami')
  const fetchLive = useEffectEvent((id: string, fetchedAt: number, signal: AbortSignal) => {
    const midnight = new Date()
    midnight.setHours(0, 0, 0, 0)
    return client.liveVisitors({ id, fetchedAt, offset: midnight.getTimezoneOffset() }, signal)
  })
  useEffect(() => {
    if (!active || !id || !fetchedAt) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined,
      last = Date.now(),
      failures = 0,
      running = false,
      paused = false,
      revoked = false
    const valid = () => !signal.aborted && feed.getSnapshot().generation === generation
    function update(status: Reading['status']) {
      set((old) =>
        old?.scope === scope && status !== 'revoked' && !(paired && status === 'error')
          ? { ...old, status }
          : { scope, status },
      )
    }
    function schedule(delay: number) {
      window.clearTimeout(timer)
      timer = window.setTimeout(refresh, delay)
    }
    function refresh() {
      poll().catch(() => {
        if (valid()) update('error')
      })
    }
    async function poll() {
      if (!valid() || !id || !fetchedAt || running || revoked) return
      if (document.hidden || Date.now() - last >= 300000) {
        paused = true
        update('paused')
        return
      }
      running = true
      try {
        const data = await fetchLive(id, fetchedAt, signal)
        if (!valid()) return
        if (!data.live) throw new Error('unavailable')
        failures = 0
        set({ scope, data, status: paused ? 'paused' : 'ready' })
      } catch (error) {
        if (!valid()) return
        if (
          error instanceof RequestError &&
          ['forbidden', 'not_found', 'conflict', 'unauthorized'].includes(error.code)
        ) {
          revoked = true
          update('revoked')
          return
        }
        failures++
        update('error')
      } finally {
        running = false
        if (valid() && !paused && !revoked) schedule(30000 * 2 ** Math.min(2, Math.max(0, failures - 1)))
      }
    }
    function resume() {
      last = Date.now()
      if (document.hidden) {
        paused = true
        window.clearTimeout(timer)
        update('paused')
      } else if (paused) {
        paused = false
        refresh()
      }
    }
    document.addEventListener('visibilitychange', resume, { signal })
    for (const name of ['keydown', 'pointerdown', 'pointermove', 'scroll'])
      window.addEventListener(name, resume, { capture: true, passive: true, signal })
    schedule(Math.max(0, fetchedAt + 30000 - Date.now()))
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [scope, id, fetchedAt, active, paired, generation, feed])
  return active && state?.scope === scope ? state : undefined
}
