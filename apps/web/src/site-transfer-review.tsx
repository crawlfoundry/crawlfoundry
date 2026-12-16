import { useState } from 'react'
import {
  transferGroups,
  type SiteTransfer,
  type SiteTransferBlocker,
  type TransferGroup,
  type SiteTransferChange,
} from '@crawlfoundry/contracts/site-transfer'
import { Button, Check, Notice } from '@crawlfoundry/ui'
import { displayDate, useSessionPage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import type { Label } from './messages.ts'

const reasons = {
  changed: 'stChanged',
  domain: 'stConflict',
  capacity: 'stCapacity',
  jobs: 'stJobs',
  funds: 'stFunds',
  connections: 'stConnections',
  schedules: 'stSchedules',
  invitations: 'stInvitations',
  documents: 'stDocuments',
  rankings: 'stProvider',
  audits: 'stAudits',
} satisfies Record<SiteTransferBlocker, Label>
const groups = {
  keywords: 'stKeywords',
  metrics: 'stMetrics',
  rankings: 'stRankings',
  audits: 'stAuditHistory',
} satisfies Record<TransferGroup, Label>

export function TransferBlocks({ items }: { items: SiteTransferBlocker[] }) {
  const { t } = useSessionPage()
  return (
    <div className="st-blocks" role="alert">
      <strong>{t('stBlocked')}</strong>
      <ul>
        {items.map((key) => (
          <li key={key}>{t(reasons[key])}</li>
        ))}
      </ul>
    </div>
  )
}

export type Review =
  { mode: 'offer'; transfer: SiteTransfer; code: string } | { mode: 'accept'; transfer: SiteTransfer }
export function TransferReview({
  review,
  busy,
  close,
  submit,
}: {
  review: Review
  busy: boolean
  close: () => void
  submit: (change: SiteTransferChange) => void
}) {
  const { t, locale } = useSessionPage()
  const { blockers, ...proof } = review.transfer
  const { sourceName, targetName, source, target, domain, expiresAt, inventory } = proof
  const sameName = sourceName.localeCompare(targetName, locale, { sensitivity: 'base' }) === 0
  const { market, language, pageLimit } = inventory
  const [approved, allow] = useState<TransferGroup[]>([])
  const [confirmed, confirm] = useState(false)
  const relevant = transferGroups.filter((group) => inventory[group] > 0)
  const expired = useDeadlines([expiresAt]) >= expiresAt
  const ready =
    confirmed &&
    !busy &&
    !expired &&
    !blockers.length &&
    relevant.every((group) => approved.includes(group))
  function send() {
    if (!ready) return
    const base = { ...proof, approved: relevant, confirmed: true as const }
    submit(
      review.mode === 'offer'
        ? { ...base, action: 'offer', code: review.code }
        : { ...base, action: 'accept' },
    )
  }
  return (
    <div className="stack st-review">
      <strong>{domain}</strong>
      <dl className="st-parties">
        <dt>{t('stFrom')}</dt>
        <dd>
          <details open={sameName}>
            <summary>
              <bdi>{sourceName}</bdi> <small>· ID</small>
            </summary>
            <small>{source}</small>
          </details>
        </dd>
        <dt>{t('stTo')}</dt>
        <dd>
          <details open={sameName}>
            <summary>
              <bdi>{targetName}</bdi> <small>· ID</small>
            </summary>
            <small>{target}</small>
          </details>
        </dd>
        <dt>{t('validUntil')}</dt>
        <dd>{displayDate(expiresAt, locale)}</dd>
      </dl>
      {expired ? (
        <Notice alert title={t('stExpired')} />
      ) : blockers.length ? (
        <TransferBlocks items={blockers} />
      ) : (
        <>
          <p className="sub">
            {t('stSettings', { market, language: language.toUpperCase(), limit: pageLimit })}
          </p>
          <p>{t('stConditions')}</p>
          {relevant.map((group) => (
            <Check
              key={group}
              disabled={busy}
              checked={approved.includes(group)}
              label={t(groups[group], { count: inventory[group], pages: inventory.pages })}
              change={(yes) =>
                allow((previous) =>
                  yes ? [...previous, group] : previous.filter((other) => other !== group),
                )
              }
            />
          ))}
          {inventory.audits > 0 && <p className="sub">{t('stAuditAccess')}</p>}
          <p>{t('stAccess')}</p>
          {review.mode === 'offer' && <p>{t('stPause')}</p>}
          <Check
            disabled={busy}
            checked={confirmed}
            change={confirm}
            label={t(review.mode === 'offer' ? 'stApproveSend' : 'stApproveAccept')}
          />
        </>
      )}
      <div className="actions">
        <Button disabled={busy} onClick={close}>
          {t(blockers.length || expired ? 'close' : 'cancel')}
        </Button>
        {!expired && !blockers.length && (
          <Button variant="primary" disabled={!ready} onClick={send}>
            {t(review.mode === 'offer' ? 'stOffer' : 'stAccept')}
          </Button>
        )}
      </div>
    </div>
  )
}
