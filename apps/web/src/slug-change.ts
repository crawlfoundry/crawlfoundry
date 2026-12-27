import { useEffect, useState } from 'react'
import type { SlugWindow } from '@crawlfoundry/contracts/slugs'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

// An address changes once in this time (address_slugs.sql).
export const changePeriod = 30 * 86400000

// Changes the readable address of an organization or website. The server checks the role
// again and keeps the old address for members, so existing links keep working.
export function useSlugChange({
  kind,
  slug,
  slugWindow,
  save,
}: {
  kind: 'organization' | 'workspace'
  slug: string | undefined
  slugWindow: SlugWindow | undefined
  save: (value: string) => Promise<{ slug: string }>
}) {
  const { feed } = useSessionPage()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Label>()
  const [now, setNow] = useState(Date.now)
  const next = slugWindow && slugWindow.nextChangeAt > now ? slugWindow.nextChangeAt : undefined
  const until = slugWindow?.correctionUntil
  const correction = until && until > now ? until : undefined
  const boundary = correction ?? next
  useEffect(() => {
    if (!boundary) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(boundary - Date.now(), 0), 86400000),
    )
    return () => clearTimeout(timer)
  }, [boundary, now])
  async function change(value: string, done: () => void) {
    setBusy(true)
    setProblem(undefined)
    try {
      const result = await save(value)
      // The address bar follows the new slug without a new history entry.
      const parts = location.pathname.split('/')
      const index = kind === 'organization' ? 2 : parts[3] === 'w' ? 4 : -1
      if (index > 0 && parts[index] === slug) {
        parts[index] = result.slug
        history.replaceState(history.state, '', parts.join('/') + location.search)
      }
      done()
      feed.refresh()
    } catch (e) {
      if (e instanceof RequestError && e.code === 'limit_reached') {
        feed.refresh()
        setNow(Date.now())
        return
      }
      setProblem(e instanceof RequestError && e.code === 'conflict' ? 'adSlugTaken' : errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  return {
    ...{ busy, problem, next, correction, now },
    blocked: !!next && !correction,
    dismiss: () => {
      setNow(Date.now())
      setProblem(undefined)
    },
    submit: (value: string, done: () => void) => {
      if (!busy && value !== slug) change(value, done).catch(feed.fail)
    },
  }
}
