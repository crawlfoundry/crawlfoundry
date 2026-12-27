import type { ReactNode } from 'react'
import { Button, Icon, Panel, Share } from '@crawlfoundry/ui'
import type { Company } from './company-profile-api.ts'
import { usePage } from './context.ts'
import { SuggestedRow } from './knowledge-brief-parts.tsx'
import type { Suggested } from './knowledge-brief-view.ts'
import type { Bulk } from './knowledge-confirm.ts'

// How far something is, in the same track as the share of confirmed statements.
export function Course({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <span
      className="kx-bar"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      <Share size="grow" value={done} className="done" />
      <Share size="grow" value={Math.max(total - done, total ? 0 : 1)} />
    </span>
  )
}

// What runs or went wrong stands in the frame of the numbers it changes.
export function Strip({
  icon,
  bad,
  children,
}: {
  icon: 'warning' | 'loading'
  bad?: boolean
  children: ReactNode
}) {
  return (
    <div className="kx-strip" role="status" data-bad={bad || undefined}>
      <Icon name={icon} />
      {children}
    </div>
  )
}
export function StripClose({ close }: { close: () => void }) {
  const { t } = usePage()
  return (
    <Button
      variant="ghost"
      icon="close"
      className="icon-only"
      title={t('close')}
      aria-label={t('close')}
      onClick={close}
    />
  )
}

export function BulkStrip({
  bulk,
  look,
  again,
  close,
}: {
  bulk: Bulk
  look: () => void
  again: () => void
  close: () => void
}) {
  const { t } = usePage()
  const { state, done, total, changed, choice, managers } = bulk
  if (state === 'running') {
    const label = t('kxBulkRuns', { done, total })
    return (
      <Strip icon="loading">
        <strong>{label}</strong>
        <Course label={label} done={done} total={total} />
      </Strip>
    )
  }
  const stopped = state === 'stopped'
  const left = stopped ? Math.max(0, total - done) : changed + choice + managers
  const why = [
    stopped && t('kxBulkStopped'),
    changed > 0 && t('kxBulkChanged', { count: changed }),
    choice > 0 && t('kxBulkChoice', { count: choice }),
    managers > 0 && t('kxBulkManagers', { count: managers }),
  ]
  return (
    <Strip icon="warning" bad>
      <span>
        <strong>{t('kxBulkLeft', { done, left })}</strong>{' '}
        <span className="sub">{why.filter(Boolean).join(' ')}</span>
      </span>
      <Button onClick={stopped ? again : look}>{t(stopped ? 'kxGoOn' : 'kxWalk')}</Button>
      <StripClose close={close} />
    </Strip>
  )
}

export type TopProps = {
  firm: Company | undefined
  known: { brand: string | null; offer: string | null; audience: string | null }
  goal: Suggested | undefined
  // The agents ask something that has no place in the ten areas.
  wished: boolean
  counts: { confirmed: number; open: number; changed: number }
  canEdit: boolean
  canManage: boolean
  // While everything is being confirmed.
  working: boolean
  // The pane beside the areas holds the next decision.
  beside: boolean
  walk: () => void
  confirmAll: () => void
  profile: () => void
  proposal: () => void
  children: ReactNode
}

function Who({ firm, known, canEdit, canManage, profile }: TopProps) {
  const { t } = usePage()
  const { brand, offer, audience } = known
  if (!brand)
    return (
      <div className="say">
        <strong>{t('kxSay')}</strong>
        <p className="sub">{t(canManage ? 'kxSayHint' : 'kxManagers')}</p>
        {canManage && canEdit && !firm?.proposal && (
          <Button icon="plus" onClick={profile}>
            {t('kxProfileNew')}
          </Button>
        )}
      </div>
    )
  return (
    <>
      <div className="say">
        <strong className="kx-name">{brand}</strong>
        <p title={offer ?? undefined}>{offer}</p>
        {audience && <p className="sub">{audience}</p>}
      </div>
      {canManage && canEdit && (
        <Button
          variant="ghost"
          icon="edit"
          className="icon-only"
          title={t('kxProfileEdit')}
          aria-label={t('kxProfileEdit')}
          onClick={profile}
        />
      )}
    </>
  )
}
function Goal({ firm, goal, wished, proposal }: TopProps) {
  const { t } = usePage()
  if (goal)
    return (
      <ul className="kx-l">
        <SuggestedRow item={goal} active={false} open={proposal} label={t('kxGoal')} />
      </ul>
    )
  if (wished)
    return (
      <p className="kx-goal">
        <Icon name="bot" />
        <span>{t('kxProposalLine')}</span>
        <Button variant="link" onClick={proposal}>
          {t('fpView')}
        </Button>
      </p>
    )
  return (
    firm?.goal && (
      <p className="kx-goal" title={firm.goal.content}>
        <Icon name="target" />
        <span>
          <b>{t('kxGoal')}</b> {firm.goal.content}
        </span>
      </p>
    )
  )
}

export function Top(props: TopProps) {
  const { t } = usePage()
  const { counts, canEdit, working, beside, walk, confirmAll, children } = props
  const { confirmed, open, changed } = counts
  const total = confirmed + open
  const parts = [
    ['kxConfirmed', confirmed, 'done'],
    ['kxChanged', changed, 'kx-changed'],
    ['kxNew', open - changed, 'kx-new'],
  ] as const
  return (
    <Panel className="kx-top">
      <div className="kx-who">
        <Who {...props} />
        <Goal {...props} />
      </div>
      <div>
        <div className="kx-count">
          <strong>
            {open ? t('kxOpen', { count: open }) : t(confirmed ? 'kxAllConfirmed' : 'kxNothingYet')}
          </strong>
          <span className="num">{t('kxShare', { done: confirmed, total })}</span>
        </div>
        <div
          className="kx-bar"
          role="img"
          aria-label={t('kxShareLabel', { done: confirmed, total })}
          title={parts
            .filter(([, count]) => count > 0)
            .map(([name, count]) => t('kxPart', { label: t(name), count }))
            .join(' · ')}
        >
          {parts.map(
            ([name, count, tone]) =>
              count > 0 && <Share key={name} size="grow" value={count} className={tone} />,
          )}
        </div>
        {open > 0 && canEdit ? (
          <div className="kx-two">
            <Button variant={beside ? 'plain' : 'primary'} icon="play" onClick={walk}>
              {t('kxWalk')}
            </Button>
            <Button icon={working ? 'loading' : 'done'} disabled={working} onClick={confirmAll}>
              {t('kxConfirmAll')}
            </Button>
          </div>
        ) : (
          <p className="sub">{t('kxOnlyConfirmed')}</p>
        )}
      </div>
      {children}
    </Panel>
  )
}
