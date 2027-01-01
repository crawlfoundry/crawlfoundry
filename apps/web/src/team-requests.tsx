import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccessRequest } from '@crawlfoundry/contracts/access-requests'
import {
  canAdminister,
  canInvite,
  Permission,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import { Button, Panel, StepDialog, TextArea, type DialogStep } from '@crawlfoundry/ui'
import { accessRequestApi } from './access-request-api.ts'
import { errorLabel, RequestError } from './api.ts'
import { displayDate } from './context.ts'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { approvalPlan, assignable, extendsOnly } from './team-access.ts'
import { AccessField, AreaFields, area, choosesArea } from './team-permissions.tsx'
import {
  SpendingDecisionDialog,
  spendingWish,
  useSpendingRequests,
  type SpendingIntent,
} from './team-spending-decision.tsx'

type Page = OrganizationPage<TeamView>
type Intent = { action: 'approve' | 'decline'; request: AccessRequest }
const levels = { customer: 'tmCustomer', read: 'tmRead', edit: 'tmEdit', manage: 'tmManage' } as const

function target(page: Page, request: AccessRequest) {
  return request.label ?? page.t('tmAll')
}

function Decision({
  page,
  intent,
  close,
}: {
  page: Page
  intent: Intent
  close: (message?: Label) => void
}) {
  const { t, view, data, feed } = page
  const { organization } = view
  const { request, action } = intent
  const queries = useQueryClient()
  const admin = canAdminister(organization)
  const [permission, setPermission] = useState(() => approvalPlan(view, request))
  const [reason, setReason] = useState('')
  const [failure, setFailure] = useState<Label>()
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const name = request.requester.name
  const widens = admin || extendsOnly(request.current, permission)
  const valid =
    action === 'decline' ||
    (permission.role === 'member' &&
      Permission.safeParse(permission).success &&
      assignable(view, permission) &&
      widens)
  const dismiss = () => {
    if (!submitting.current) close()
  }
  function submit() {
    if (submitting.current || !valid) return
    submitting.current = true
    setBusy(true)
    setFailure(undefined)
    const text = reason.trim()
    accessRequestApi(data.identity.session, organization)
      .decide(
        request.id,
        action === 'approve'
          ? {
              decision: 'approve',
              revision: organization.revision,
              memberRevision: request.memberRevision,
              permission,
            }
          : { decision: 'decline', ...(text ? { reason: text } : {}) },
      )
      .then(async () => {
        await queries.invalidateQueries({ queryKey: ['access-requests'] })
        if (action === 'approve') feed.refresh()
        close(action === 'approve' ? 'rqApproved' : 'rqDeclined')
      })
      .catch((error: unknown) => {
        queries.invalidateQueries({ queryKey: ['access-requests'] }).catch(() => undefined)
        if (error instanceof RequestError && error.code === 'conflict') setFailure('tmStale')
        else if (error instanceof RequestError && error.code === 'not_found') setFailure('rqGone')
        else setFailure(errorLabel(error))
      })
      .finally(() => {
        submitting.current = false
        setBusy(false)
      })
  }
  const current = { role: 'member' as const, ...request.current }
  const asked = { value: permission, update: setPermission, t, view, memberOnly: true }
  const wheres = action === 'approve' && choosesArea(permission)
  const problem = failure && (
    <p className="tm-failure" role="alert">
      {t(failure)}
    </p>
  )
  const last = (
    <>
      {action === 'approve' && <p className="sub">{t('rqApproveHint', { name })}</p>}
      {action === 'approve' && !widens && <p role="alert">{t('rqNarrow')}</p>}
      {problem}
    </>
  )
  const steps: DialogStep[] = [
    {
      id: 'access',
      label: t('tmKind'),
      content: (
        <>
          <div className="stack compact">
            <strong>
              <bdi>{name}</bdi>
            </strong>
            <span>
              {t('rqWants', { level: t(levels[request.level]), target: target(page, request) })}
            </span>
            {request.reason && (
              <q className="sub">
                <bdi>{request.reason}</bdi>
              </q>
            )}
            <span className="sub">
              {t('rqCurrent', {
                level: t(current.scope === 'none' ? 'tmNone' : levels[current.level]),
                scope: area(view, current, t),
              })}
            </span>
          </div>
          {action === 'approve' ? (
            <AccessField {...asked} />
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
          {!wheres && last}
        </>
      ),
    },
    ...(wheres
      ? [
          {
            id: 'where',
            label: t('sites'),
            content: (
              <>
                <AreaFields {...asked} />
                {last}
              </>
            ),
          },
        ]
      : []),
  ]
  return (
    <StepDialog
      title={t(action === 'approve' ? 'rqApproveFor' : 'rqDeclineFor', { name })}
      closeLabel={t('close')}
      close={dismiss}
      busy={busy}
      steps={steps}
      finish={{
        label: t(action === 'approve' ? 'rqApprove' : 'rqDecline'),
        ready: valid,
        className: action === 'decline' ? 'tm-destructive' : undefined,
        run: submit,
      }}
    />
  )
}

// Open requests for access or spending the reader may decide. The section only
// appears while at least one is open.
export function AccessRequests({ page, done }: { page: Page; done: (message: Label) => void }) {
  const { t, view, data, locale, generation } = page
  const { organization } = view
  const [intent, setIntent] = useState<Intent>()
  const [allowing, setAllowing] = useState<SpendingIntent>()
  const spending = useSpendingRequests(page)
  const query = useQuery({
    queryKey: ['access-requests', organization.organizationId, organization.accessRevision, generation],
    enabled: canInvite(organization),
    queryFn: ({ signal }) => accessRequestApi(data.identity.session, organization).list(signal),
    refetchInterval: 30_000,
  })
  const requests = [
    ...(query.data?.requests ?? []).map((request) => ({
      request,
      wish: t('rqWants', { level: t(levels[request.level]), target: target(page, request) }),
      decide: (action: Intent['action']) => setIntent({ action, request }),
    })),
    ...spending.map((request) => ({
      request,
      wish: spendingWish(page, request),
      decide: (action: Intent['action']) => setAllowing({ action, request }),
    })),
  ].toSorted((a, b) => b.request.createdAt - a.request.createdAt)
  if (!requests.length && !intent && !allowing) return null
  return (
    <>
      {requests.length > 0 && (
        <Panel title={t('rqTitle')}>
          <ul className="tm-invitations">
            {requests.map(({ request, wish, decide }) => {
              const name = request.requester.name
              return (
                <li key={request.id}>
                  <div className="tm-details">
                    <strong>
                      <bdi>{name}</bdi>
                    </strong>
                    <span className="sub">
                      <bdi>{request.requester.email}</bdi>
                    </span>
                  </div>
                  <div className="tm-details">
                    <span>{wish}</span>
                    <span className="sub">
                      {request.mine
                        ? displayDate(request.createdAt, locale)
                        : t('rqAsked', { name: request.approver }) +
                          ' · ' +
                          displayDate(request.createdAt, locale)}
                    </span>
                    {request.reason && (
                      <q className="sub">
                        <bdi>{request.reason}</bdi>
                      </q>
                    )}
                  </div>
                  <div className="actions">
                    <Button
                      icon="check"
                      aria-label={t('rqApproveFor', { name })}
                      onClick={() => decide('approve')}
                    >
                      {t('rqApprove')}
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={t('rqDeclineFor', { name })}
                      onClick={() => decide('decline')}
                    >
                      {t('rqDecline')}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </Panel>
      )}
      {intent && (
        <Decision
          key={intent.action + intent.request.id}
          page={page}
          intent={intent}
          close={(message) => {
            setIntent(undefined)
            if (message) done(message)
          }}
        />
      )}
      {allowing && (
        <SpendingDecisionDialog
          key={allowing.action + allowing.request.id}
          page={page}
          intent={allowing}
          close={(message) => {
            setAllowing(undefined)
            if (message) done(message)
          }}
        />
      )}
    </>
  )
}
