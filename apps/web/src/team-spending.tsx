import { useState } from 'react'
import {
  canAdminister,
  type Member,
  type Permission,
  type Spending,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import { Field, Select } from '@crawlfoundry/ui'
import type { Locale, Translate } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro, parseEurCents } from './order-money.tsx'

const highestCents = 2147483646
type Mode = Spending['mode']
const modes = {
  none: 'adSpendNone',
  limited: 'adSpendLimited',
  unlimited: 'adSpendUnlimited',
} as const satisfies Record<Mode, string>

// Reading, the client view and billing alone never start a paid request.
export const spends = ({ role, scope, level }: Pick<Permission, 'scope' | 'level'> & { role: string }) =>
  role !== 'member' || (scope !== 'none' && (level === 'edit' || level === 'manage'))

const worth = (spending: Spending) =>
  spending.mode === 'unlimited' ? Infinity : spending.mode === 'limited' ? spending.maximumCents : 0

// The most the reader may allow someone of this role. Owners allow anything,
// admins up to their own allowance and only for members.
export function grantable(view: TeamView, self: string, role: Member['role']) {
  if (view.organization.role === 'owner') return Infinity
  if (!canAdminister(view.organization) || role !== 'member') return 0
  const own = view.members.find((member) => member.id === self)
  return own ? worth(own.spending) : 0
}
// An allowance above the reader's own may stay as it is or be lowered.
export const ceiling = (grant: number, current: Spending) => Math.max(grant, worth(current))

// The form keeps the typed amount while another choice is selected.
export type Allowance = { mode: Mode; amount: string }
export function allowance(spending: Spending, locale: Locale): Allowance {
  if (spending.mode !== 'limited') return { mode: spending.mode, amount: '' }
  const euros = spending.maximumCents / 100
  const amount = euros.toLocaleString(locale, {
    useGrouping: false,
    minimumFractionDigits: Number.isInteger(euros) ? 0 : 2,
  })
  return { mode: 'limited', amount }
}
export function spendingOf({ mode, amount }: Allowance, most = Infinity): Spending | null {
  if (mode === 'none') return { mode }
  if (mode === 'unlimited') return most === Infinity ? { mode } : null
  const maximumCents = parseEurCents(amount, highestCents)
  return maximumCents && maximumCents <= most ? { mode, maximumCents } : null
}
export const exceeds = (a: Spending, b: Spending) => worth(a) > worth(b)
export const sameSpending = (a: Spending, b: Spending) => worth(a) === worth(b)

export function SpendingField({
  value,
  update,
  most = Infinity,
  without = false,
  hint,
  t,
  locale,
}: {
  value: Allowance
  update: (next: Allowance) => void
  // The most that may be chosen here, in cents.
  most?: number
  // A request or its approval cannot ask for nothing.
  without?: boolean
  hint?: string | undefined
  t: Translate
  locale: Locale
}) {
  const options = (['none', 'limited', 'unlimited'] as const).filter(
    (mode) =>
      (mode !== 'none' || !without) &&
      (mode !== 'limited' || most > 0) &&
      (mode !== 'unlimited' || most === Infinity),
  )
  const cents = parseEurCents(value.amount, highestCents)
  const problem =
    value.mode !== 'limited' || !value.amount.trim()
      ? undefined
      : !cents
        ? t('tmSpendInvalid')
        : cents > most
          ? t('tmSpendMost', { limit: euro(most, locale) })
          : undefined
  return (
    <>
      <div className="field">
        <span>{t('adSpending')}</span>
        <Select<Mode>
          label={t('adSpending')}
          value={value.mode}
          options={options.map((mode) => ({ value: mode, label: t(modes[mode]) }))}
          change={(mode) => update({ ...value, mode })}
        />
        {hint && <span className="sub">{hint}</span>}
      </div>
      {value.mode === 'limited' && (
        <Field
          type="text"
          label={t('adSpendAmount')}
          value={value.amount}
          change={(amount) => update({ ...value, amount })}
          maxLength={11}
          autoComplete="off"
        />
      )}
      {problem && <p role="alert">{problem}</p>}
    </>
  )
}

// The choice inside the team dialog, for an invitation or for a member. spending
// is undefined where nothing can be set and null while the amount is not valid.
export function useAllowance(
  { view, data, t, locale }: OrganizationPage<TeamView>,
  permission: Permission,
  member?: Member,
) {
  const [value, setValue] = useState(() => allowance(member?.spending ?? { mode: 'none' }, locale))
  const self = data.identity.subject
  if (!spends(permission) || (member && !member.canSetSpending))
    return { field: null, spending: undefined, changed: false }
  const most = member
    ? ceiling(grantable(view, self, member.role), member.spending)
    : grantable(view, self, permission.role)
  if (most === 0) {
    const reason = !canAdminister(view.organization)
      ? 'tmSpendAdmins'
      : permission.role === 'admin'
        ? 'tmSpendAdminRule'
        : 'tmSpendOwnNone'
    const field = (
      <div className="field">
        <span>{t('adSpending')}</span>
        <span className="sub">{t(reason)}</span>
      </div>
    )
    return { field, spending: undefined, changed: false }
  }
  const own = grantable(view, self, 'member')
  const spending = spendingOf(value, most)
  return {
    field: (
      <SpendingField
        value={value}
        update={setValue}
        most={most}
        hint={
          own === Infinity || own === 0
            ? t('tmSpendHelp')
            : t('tmSpendOwn', { limit: euro(own, locale) })
        }
        t={t}
        locale={locale}
      />
    ),
    spending,
    changed: !!member && !!spending && !sameSpending(member.spending, spending),
  }
}

// What a member spent this month and may spend, for the member list.
export function memberSpending(member: Member, t: Translate, locale: Locale) {
  if (!spends(member)) return '–'
  const { spending, spentCents } = member
  const spent = euro(spentCents, locale)
  if (spending.mode === 'none') return t('tmNo')
  return spending.mode === 'limited'
    ? t('tmSpendOf', { spent, limit: euro(spending.maximumCents, locale) })
    : t('tmSpendFree', { spent })
}

// What an invited person may spend after joining.
export const invitedSpending = (spending: Spending, t: Translate, locale: Locale) =>
  spending.mode === 'limited'
    ? t('adSpendUpTo', { limit: euro(spending.maximumCents, locale) })
    : t(spending.mode === 'none' ? 'adSpendNone' : 'adSpendUnlimited')
