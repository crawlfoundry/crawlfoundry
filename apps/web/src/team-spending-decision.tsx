import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { SpendingRequest } from '@crawlfoundry/contracts/access-requests'
import { canAdminister, type TeamView } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, TextArea } from '@crawlfoundry/ui'
import { spendingApi } from './team-spending-api.ts'
import { errorLabel, RequestError } from './api.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import type { OrganizationPage } from './organization-context.ts'
import {
  allowance,
  ceiling,
  exceeds,
  grantable,
  spendingOf,
  SpendingField,
  type Allowance,
} from './team-spending.tsx'

type Page = OrganizationPage<TeamView>
export type SpendingIntent = { action: 'approve' | 'decline'; request: SpendingRequest }

export function useSpendingRequests({ view, data, generation }: Page) {
  const { organization } = view
  const query = useQuery({
    queryKey: [
      'spending-requests',
      organization.organizationId,
      organization.accessRevision,
      generation,
    ],
    enabled: canAdminister(organization),
    queryFn: ({ signal }) => spendingApi(data.identity.session, organization).list(signal),
    refetchInterval: 30_000,
  })
  return query.data?.requests ?? []
}

export const spendingWish = ({ t, locale }: Page, { maximumCents }: SpendingRequest) =>
  maximumCents === null ? t('spWantsAll') : t('spWants', { limit: euro(maximumCents, locale) })

export function SpendingDecisionDialog({
  page,
  intent,
  close,
}: {
  page: Page
  intent: SpendingIntent
  close: (message?: Label) => void
}) {
  const { t, locale, view, data, feed, generation } = page
  const { organization } = view
  const { request, action } = intent
  const queries = useQueryClient()
  const role = view.members.find((member) => member.id === request.requester.id)?.role ?? 'member'
  const own = grantable(view, data.identity.subject, role)
  const most = ceiling(own, request.spending)
  // An admin may allow less than the person asked for, up to the own allowance.
  const [draft, setDraft] = useState<Allowance>(() => {
    const wish = Math.min(request.maximumCents ?? Infinity, most)
    return allowance(
      wish === Infinity ? { mode: 'unlimited' } : { mode: 'limited', maximumCents: wish },
      locale,
    )
  })
  const [reason, setReason] = useState('')
  const [failure, setFailure] = useState<Label>()
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const name = request.requester.name
  const spending = spendingOf(draft, most)
  const more = !!spending && exceeds(spending, request.spending)
  const valid = action === 'decline' || more
  const { spending: current, spentCents } = request
  function submit() {
    if (submitting.current || !valid) return
    submitting.current = true
    setBusy(true)
    setFailure(undefined)
    const text = reason.trim()
    spendingApi(data.identity.session, organization)
      .decide(
        request.id,
        action === 'approve' && spending && spending.mode !== 'none'
          ? { decision: 'approve', revision: organization.revision, spending }
          : { decision: 'decline', ...(text ? { reason: text } : {}) },
      )
      .then(async () => {
        await queries.invalidateQueries({ queryKey: ['spending-requests'] })
        if (action === 'approve') {
          feed.refresh()
          await queries.invalidateQueries({
            queryKey: ['directory', generation, organization.organizationId],
          })
        }
        close(action === 'approve' ? 'rqApproved' : 'rqDeclined')
      })
      .catch((error: unknown) => {
        queries.invalidateQueries({ queryKey: ['spending-requests'] }).catch(() => undefined)
        const code = error instanceof RequestError ? error.code : undefined
        setFailure(code === 'conflict' ? 'tmStale' : code === 'not_found' ? 'rqGone' : errorLabel(error))
      })
      .finally(() => {
        submitting.current = false
        setBusy(false)
      })
  }
  const dismiss = () => {
    if (!submitting.current) close()
  }
  return (
    <Dialog
      title={t(action === 'approve' ? 'rqApproveFor' : 'rqDeclineFor', { name })}
      close={dismiss}
      closeLabel={t('close')}
    >
      <form
        className="tm-dialog stack"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className="tm-scroll">
          <fieldset className="stack" disabled={busy}>
            <div className="stack compact">
              <strong>
                <bdi>{name}</bdi>
              </strong>
              <span>{spendingWish(page, request)}</span>
              {request.reason && (
                <q className="sub">
                  <bdi>{request.reason}</bdi>
                </q>
              )}
              <span className="sub">
                {current.mode === 'limited'
                  ? t('spNow', {
                      limit: euro(current.maximumCents, locale),
                      spent: euro(spentCents, locale),
                    })
                  : t('spNowNone')}
              </span>
            </div>
            {action === 'approve' ? (
              <>
                <SpendingField
                  value={draft}
                  update={setDraft}
                  most={most}
                  without
                  hint={
                    own === Infinity ? t('spApproveHint') : t('tmSpendOwn', { limit: euro(own, locale) })
                  }
                  t={t}
                  locale={locale}
                />
                {spending && !more && <p role="alert">{t('spApproveLess')}</p>}
              </>
            ) : (
              <>
                <TextArea
                  label={t('rqReason')}
                  value={reason}
                  change={setReason}
                  rows={2}
                  maxLength={280}
                />
                <p className="sub">{t('rqDeclineHint', { name })}</p>
              </>
            )}
          </fieldset>
        </div>
        {failure && (
          <p className="tm-failure" role="alert">
            {t(failure)}
          </p>
        )}
        <div className="actions end">
          <Button disabled={busy} onClick={dismiss}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!valid || busy}
            className={action === 'decline' ? 'tm-destructive' : ''}
            icon={busy ? 'loading' : undefined}
          >
            {t(action === 'approve' ? 'rqApprove' : 'rqDecline')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
