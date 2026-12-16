import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'

// Keep the evidence next to the selected row. Keyboard users can move
// between the detail and the table without a focus trap.
export function LinkDetail({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const { t } = useSessionPage()
  const heading = useId()
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const opener = document.activeElement
    const detail = ref.current
    detail?.focus({ preventScroll: true })
    detail?.scrollIntoView({ block: 'nearest' })
    return () => {
      if (opener instanceof HTMLElement && detail?.contains(document.activeElement))
        opener.focus({ preventScroll: true })
    }
  }, [])
  return (
    <section
      ref={ref}
      className="bl-detail"
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
      }}
    >
      <div className="feature-row split">
        <h3 id={heading}>{title}</h3>
        <Button variant="ghost" icon="close" onClick={close}>
          {t('close')}
        </Button>
      </div>
      {children}
    </section>
  )
}
