import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// A list and, once something is chosen, its details at the right in the same frame. The list
// stays where it is and gets narrower. On a phone the details take its place.
export function Split({
  head,
  under,
  list,
  label,
  detail,
}: {
  // Search and filters above both halves.
  head: ReactNode
  // A row of its own between the tools and the list.
  under?: ReactNode
  list: ReactNode
  label: string
  detail: ReactNode
}) {
  return (
    <section className={'panel kv-split' + (detail ? ' open' : '')} aria-label={label}>
      <div className="kv-tools">{head}</div>
      {under && <div className="kv-under">{under}</div>}
      <div className="kv-halves">
        <div className="kv-list">{list}</div>
        {detail}
      </div>
    </section>
  )
}

export function Detail({
  title,
  sub,
  tools,
  close,
  children,
}: {
  title: ReactNode
  sub?: ReactNode
  tools?: ReactNode
  close: () => void
  children: ReactNode
}) {
  const { t } = usePage()
  const host = useRef<HTMLElement>(null)
  // The place that opened it, for the way back.
  const opener = useRef<Element | null>(null)
  useEffect(() => {
    opener.current = document.activeElement
    host.current?.focus({ preventScroll: true })
    return () => {
      const before = opener.current
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <section
      ref={host}
      className="kv-detail"
      tabIndex={-1}
      aria-label={t('kvDetail')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.stopPropagation()
        close()
      }}
    >
      <header className="kv-detail-head">
        <Button variant="link" icon="left" className="kv-back" onClick={close}>
          {t('kvBack')}
        </Button>
        <div className="kv-detail-title">
          <h2>{title}</h2>
          {sub && <p className="sub">{sub}</p>}
        </div>
        <div className="kv-detail-tools">
          {tools}
          <Button
            variant="ghost"
            icon="close"
            className="icon-only kv-close"
            aria-label={t('kvCloseDetail')}
            title={t('kvCloseDetail')}
            onClick={close}
          />
        </div>
      </header>
      {children}
    </section>
  )
}
