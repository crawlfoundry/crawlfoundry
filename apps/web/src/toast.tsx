import './closure.css'
import { useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@crawlfoundry/ui'
import { announce } from './closure-api.ts'
import { useSessionPage } from './context.ts'

// An open window makes everything behind it unreachable, so the message moves into the top one.
function watch(changed: () => void) {
  const observer = new MutationObserver(changed)
  const attributes = { attributes: true, attributeFilter: ['open'] }
  observer.observe(document.body, { subtree: true, childList: true, ...attributes })
  return () => observer.disconnect()
}
const topWindow = () => [...document.querySelectorAll('dialog[open]')].at(-1)

// The one short message at the lower edge (announce).
export function Toast({ text, children }: { text: string; children?: ReactNode }) {
  const { t } = useSessionPage()
  const host = useSyncExternalStore(watch, topWindow)
  const message = (
    <div className="closure-toast" role="status">
      <span>{text}</span>
      {children && <span className="closure-toast-links">{children}</span>}
      <Button variant="ghost" icon="close" aria-label={t('close')} onClick={() => announce()} />
    </div>
  )
  return host ? createPortal(message, host) : message
}
