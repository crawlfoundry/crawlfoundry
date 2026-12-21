import type { ActivityRow } from '@crawlfoundry/contracts/activity'
import type { Label, Translate } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { kinds, orderStates } from './keyword-orders-history.tsx'
import { exportRows } from './delimited.ts'
type Event = Extract<ActivityRow, { kind: 'organization' }>
const names = {
  dailyLimit: 'brLimitEvent',
  monthlyLimit: 'brMonthlyLimitEvent',
  created: 'orgEventCreated',
  rename: 'orgEventRename',
  addSite: 'orgEventSite',
  addCustomer: 'orgEventClient',
  renameCustomer: 'orgEventClientRename',
  assign: 'orgEventAssign',
  invite: 'orgEventInvite',
  renew: 'orgEventRenew',
  revoke: 'orgEventRevoke',
  join: 'orgEventJoin',
  permissions: 'orgEventPermissions',
  remove: 'orgEventRemove',
  leave: 'orgEventLeave',
  transferOwner: 'orgEventOwner',
  offerSite: 'orgEventOfferSite',
  withdrawSite: 'orgEventWithdrawSite',
  transferSite: 'orgEventTransferSite',
  receiveSite: 'orgEventReceiveSite',
  releaseReport: 'orgEventPublish',
  withdrawReport: 'orgEventWithdraw',
  operatorIssue: 'orgEventOperatorIssue',
} as const satisfies Record<Event['action'], Label>

export function accessText(t: Translate, role: string, scope: string, level: string, billing: boolean) {
  const access =
    role === 'owner'
      ? 'orgAccessOwner'
      : role === 'admin'
        ? 'orgAccessAdmin'
        : level === 'manage'
          ? 'orgAccessManage'
          : level === 'edit'
            ? 'orgAccessEdit'
            : level === 'read'
              ? 'orgAccessRead'
              : 'orgAccessCustomer'
  const target =
    scope === 'all'
      ? 'orgAccessAll'
      : scope === 'site'
        ? 'orgAccessSite'
        : scope === 'customer'
          ? 'orgAccessClient'
          : 'orgAccessNone'
  return [t(access), t(target), billing && role === 'member' ? t('orgAccessBilling') : null]
    .filter(Boolean)
    .join(' · ')
}

export function detail(page: OrganizationPage, event: Event, text: string | null) {
  if (!text) return '–'
  if (event.action === 'monthlyLimit' && text === 'none') return '∞'
  if (event.action === 'dailyLimit' || event.action === 'monthlyLimit')
    return new Intl.NumberFormat(page.locale, { style: 'currency', currency: 'EUR' }).format(
      Number(text) / 100,
    )
  if (
    !['invite', 'renew', 'join', 'permissions', 'transferOwner', 'remove', 'leave', 'revoke'].includes(
      event.action,
    )
  )
    return text
  const [role, scope, level, billing, ...targets] = text.split('/')
  if (!role || !scope || !level) return role === 'owner' ? page.t('orgAccessOwner') : text
  const named = targets.map(
    (id) =>
      page.view.customers.find((c) => c.id === id)?.name ??
      page.view.sites.find((s) => s.workspaceId === id)?.domain ??
      page.t(scope === 'customer' ? 'orgUnknownClient' : 'orgUnknownSite'),
  )
  return [accessText(page.t, role, scope, level, billing === 'true'), ...named].join(' · ')
}

export function activityLabel(t: Translate, row: ActivityRow) {
  switch (row.kind) {
    case 'organization':
      return t(names[row.action])
    case 'task':
      return t('orgLogCreated')
    case 'decision':
      return t(row.decision === 'applied' ? 'orgLogApplied' : 'orgLogDeclined')
    case 'audit':
      return t(row.recheck ? 'orgLogCheck' : 'orgLogAudit') + ' · ' + t(row.state)
    case 'keywords':
      return [
        row.simulated ? t('koSimulated') : t('koHistory'),
        t(kinds[row.measurement]),
        t(orderStates[row.state][0]),
      ].join(' · ')
  }
}

export function exportActivity(page: OrganizationPage, rows: ActivityRow[]) {
  const { t } = page
  const domains = new Map(page.view.sites.map((s) => [s.workspaceId, s.domain]))
  exportRows('activity', [
    [
      t('orgLogEvent'),
      t('orgWorkspace'),
      t('orgLogWho'),
      t('orgLogAt') + ' (UTC)',
      t('orgTarget'),
      t('orgChangedFrom'),
      t('orgChangedTo'),
    ],
    ...rows.map((row) => [
      activityLabel(t, row),
      row.workspaceId ? (domains.get(row.workspaceId) ?? null) : null,
      row.actor,
      new Date(row.at).toISOString(),
      row.kind === 'organization' ? row.target : null,
      row.kind === 'organization' && row.before ? detail(page, row, row.before) : null,
      row.kind === 'organization' && row.after ? detail(page, row, row.after) : null,
    ]),
  ])
}
