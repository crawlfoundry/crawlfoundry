import type { ReactNode } from 'react'
import { Button, PageName } from '@crawlfoundry/ui'
import type { Admin } from './admin-state.ts'
import type { Check } from './admin-checks.ts'
import { displayDate, useSessionPage, type Search } from './context.ts'
import { operatorEntry } from './operator-places.ts'
import { useCrumb } from './page-path.ts'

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
// The name of an organization opens its own page.
export function TeamLink({ id, name }: { id: string; name: string }) {
  const { go, href } = useSessionPage()
  const page = { s: 'organizations' as const, entry: id }
  return (
    <Button
      variant="link"
      className="ad-name"
      href={href('/betreiber', page)}
      onClick={() => go('/betreiber', page)}
    >
      {name}
    </Button>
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
// Every decision waits on the overview. The page it belongs to only says that there is one.
export function WaitingRow({ count }: { count: number }) {
  const { t, go, href } = useSessionPage()
  return (
    <Row top={t('obDecisions', { count })} sub={t('obDecisionsText')}>
      <Button href={href('/betreiber', {})} onClick={() => go('/betreiber', {})}>
        {t('adOpen')}
      </Button>
    </Row>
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
// The head of a page below an entry, such as one person or Connect. The path leads back.
export function SubHead({
  to,
  title,
  sub,
  body,
  children,
}: {
  to: Search
  title: string
  sub?: ReactNode
  // What belongs to the name, in the same card.
  body?: ReactNode
  children?: ReactNode
}) {
  const { t } = useSessionPage()
  const crumb = useCrumb()
  return (
    <section className="panel site-setting">
      <PageName title={title} trail={[crumb(t(operatorEntry(to.s).label), '/betreiber', to)]} />
      <header className="site-setting-head">
        <div>
          <h2>{title}</h2>
          {sub && <p className="ad-mail">{sub}</p>}
        </div>
        {children}
      </header>
      {body}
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
