import { useSyncExternalStore } from 'react'
import { Button, Notice } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'

// The rest of a confirmed order that was cut short, as a notice. A changed right
// rebuilds the whole page (live.ts), so the notice cannot live in the page. Only
// the same session, website and tool see it.
let cut: string | undefined
const readers = new Set<() => void>()
function setCut(next: string | undefined) {
  cut = next
  for (const read of readers) read()
}
export const accessLost = (error: unknown) =>
  error instanceof RequestError && ['unauthorized', 'forbidden', 'not_found'].includes(error.code)
export function useCutOrder(tool: 'competitors', canBuy: boolean | undefined) {
  const { t, data, site } = usePage()
  const key = [data.identity.session, site.workspaceId, tool].join('/')
  const shown =
    useSyncExternalStore(
      (read) => {
        readers.add(read)
        return () => readers.delete(read)
      },
      () => cut,
    ) === key
  const clear = () => {
    if (cut === key) setCut(undefined)
  }
  const notice = shown && (
    <Notice
      alert
      tone="amber"
      title={t(canBuy === false ? 'forbidden' : 'dvBuyStopped')}
      description={canBuy === false && t('dvBuyStopped')}
      action={<Button onClick={clear}>{t('close')}</Button>}
    />
  )
  return { shown, notice, clear, note: () => setCut(key) }
}
