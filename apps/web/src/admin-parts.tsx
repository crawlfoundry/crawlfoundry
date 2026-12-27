import type { ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { Admin } from './admin-state.ts'
import type { Check } from './admin-checks.ts'
import { displayDate, useSessionPage, type Search } from './context.ts'

export function StateText({ check }: { check: Check }) {
  const { t } = useSessionPage()
  return <span className={'state-text ' + check.tone}>{t(check.state)}</span>
}
export function Two({ top, sub }: { top: ReactNode; sub?: ReactNode }) {
  return (
    <span className="cell-label">
      <strong>{top}</strong>
      {sub && <span className="sub">{sub}</span>}
    </span>
  )
}
export function Row({ top, sub, children }: { top: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <li>
      <Two top={top} sub={sub} />
      <span className="ad-end">{children}</span>
    </li>
  )
}
// One line says whether it is fine. The details unfold.
export function Fold({
  top,
  sub,
  end,
  open,
  children,
}: {
  top: ReactNode
  sub?: ReactNode
  end?: ReactNode
  open?: boolean
  children: ReactNode
}) {
  return (
    <li className="ad-fold">
      <details open={open}>
        <summary>
          <Two top={top} sub={sub} />
          <span className="ad-end">{end}</span>
        </summary>
        {children}
      </details>
    </li>
  )
}
// What happened and, where the log names somebody, who did it.
export function useEventText() {
  const { t } = useSessionPage()
  return ({ event, by }: NonNullable<Admin['status']>['events'][number]) =>
    by ? t('adEventBy', { event: t(event), name: by }) : t(event)
}
export function Stamp({ at }: { at: number }) {
  const { locale } = useSessionPage()
  return <time dateTime={new Date(at).toISOString()}>{displayDate(at, locale)}</time>
}
// The head of a page below an entry, such as one person or Connect.
export function SubHead({
  to,
  back,
  title,
  sub,
  children,
}: {
  to: Search
  back: string
  title: string
  sub?: ReactNode
  children?: ReactNode
}) {
  const { go, href } = useSessionPage()
  return (
    <section className="panel site-setting">
      <header className="site-setting-head">
        <div className="op-back">
          <Button
            variant="ghost"
            icon="left"
            className="icon-only"
            aria-label={back}
            title={back}
            href={href('/betreiber', to)}
            onClick={() => go('/betreiber', to)}
          />
          <div>
            <h2>{title}</h2>
            {sub && <p className="ad-mail">{sub}</p>}
          </div>
        </div>
        {children}
      </header>
    </section>
  )
}
export function Refresh({ admin, also }: { admin: Admin; also?: () => Promise<unknown> }) {
  const { t } = useSessionPage()
  return (
    <Button
      icon="refresh"
      disabled={admin.busy}
      onClick={() => {
        Promise.all([admin.refresh(), also?.()]).catch(() => undefined)
      }}
    >
      {t('adRefresh')}
    </Button>
  )
}
