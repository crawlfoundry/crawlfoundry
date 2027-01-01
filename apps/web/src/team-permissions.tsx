import { useState } from 'react'
import { canAdminister, type Permission, type TeamView } from '@crawlfoundry/contracts/organization'
import { Check, Field, Icon, Select } from '@crawlfoundry/ui'
import { Paged } from './paged.tsx'
import type { Label, Translate } from './messages.ts'
import {
  accessKind,
  choices,
  forKind,
  forScope,
  grantableKinds,
  levelLabel,
  roleLabel,
  scopes,
  type Access,
  type AccessKind,
} from './team-access.ts'

export { roleLabel }

const scope = { all: 'tmAll', site: 'tmSites', customer: 'tmCustomers', none: 'tmNone' } as const
const scopeHelp = {
  all: 'tmAllHelp',
  site: 'tmSitesHelp',
  customer: 'tmCustomersHelp',
  none: 'tmNoneHelp',
} as const

export function area(view: TeamView, access: Access, t: Translate, full = false) {
  if (access.role !== 'member' || access.scope === 'all') return t('tmAll')
  if (access.scope === 'none') return t('tmNone')
  const targets = new Set(access.targets)
  const chosen = choices(view, access.scope).filter((entry) => targets.has(entry.id))
  const first = chosen[0]
  if (!first || chosen.length !== targets.size) return t('tmMissing')
  if (full || chosen.length === 1) return chosen.map((item) => item.name).join(', ')
  return t('tmMore', { name: first.name, n: chosen.length - 1 })
}

type Props = {
  t: Translate
  view: TeamView
  value: Permission
  update: (next: Permission) => void
  // Hides the role choice where only member access may be granted.
  memberOnly?: boolean
}

function Targets({ view, value, update, t }: Props) {
  const [query, setQuery] = useState('')
  const items = choices(view, value.scope)
  const filtered = items.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()))
  const selected = new Set(value.targets)
  const missing = value.targets.some((id) => !items.some((item) => item.id === id))
  return (
    <fieldset className="tm-targets">
      <legend>{t(value.scope === 'site' ? 'tmChooseSite' : 'tmChooseCustomer')}</legend>
      {items.length > 6 && (
        <Field type="search" label={t('tmTargets')} value={query} change={setQuery} />
      )}
      <Paged items={filtered} most={5} of={query}>
        {(shown) => (
          <div className="tm-checks">
            {shown.map(({ id, name }) => (
              <Check
                key={id}
                label={name}
                checked={selected.has(id)}
                disabled={!selected.has(id) && selected.size >= 100}
                change={(on) =>
                  update({
                    ...value,
                    targets: on
                      ? [...value.targets, id]
                      : value.targets.filter((target) => target !== id),
                  })
                }
              />
            ))}
            {!shown.length && <span className="sub">{t('tmNoMatch')}</span>}
          </div>
        )}
      </Paged>
      <div className="sub">{t('tmSelection', { n: selected.size })}</div>
      {missing && <p role="alert">{t('tmMissing')}</p>}
    </fieldset>
  )
}

// What the chosen access allows and what it does not, in plain words.
const allows: Record<AccessKind, Label[]> = {
  read: ['tmCanSee'],
  edit: ['tmCanSee', 'tmCanStart', 'tmCanBuy'],
  manage: [
    'tmCanSee',
    'tmCanStart',
    'tmCanBuy',
    'tmCanApprove',
    'tmCanDelete',
    'tmCanSettings',
    'tmCanInvite',
  ],
  customer: ['tmCanReports'],
  none: ['tmCanBilling'],
  admin: ['tmCanAll', 'tmCanTeam', 'tmCanApprove', 'tmCanBilling'],
}
const denies: Record<AccessKind, Label[]> = {
  read: ['tmCanStart', 'tmCanBuy', 'tmCanSettings'],
  edit: ['tmCanApprove', 'tmCanDelete', 'tmCanSettings'],
  manage: ['tmCanRemove'],
  customer: ['tmCanSee', 'tmCanCosts', 'tmCanSettings'],
  none: ['tmCanSee'],
  admin: ['tmCanAdmins', 'tmCanTransfer'],
}
export function Rights({ access, t }: { access: Access; t: Translate }) {
  const kind = accessKind(access)
  const billing: Label[] =
    access.role === 'member' && kind !== 'none' && kind !== 'customer' ? ['tmCanBilling'] : []
  const list = (labels: Label[], can: boolean) =>
    labels.map((label) => (
      <li key={label} className={can ? 'can' : 'cannot'}>
        <Icon name={can ? 'check' : 'close'} />
        <span>
          <span className="sr">{t(can ? 'tmMay' : 'tmMayNot')} </span>
          {t(label)}
        </span>
      </li>
    ))
  return (
    <aside className="tm-rights">
      <strong>{roleLabel(access, t)}</strong>
      <ul>
        {list([...allows[kind], ...(access.billing ? billing : [])], true)}
        {list([...denies[kind], ...(access.billing ? [] : billing)], false)}
      </ul>
    </aside>
  )
}

// Admins reach every website, billing contacts none. Everyone else gets a choice.
export const choosesArea = (access: Access) => !['admin', 'none'].includes(accessKind(access))

// What somebody may do. Where they may do it is the next step of the window.
export function AccessField({ t, view, value, update, memberOnly }: Props) {
  const kind = accessKind(value)
  const kinds = grantableKinds(view, memberOnly)
  return (
    <>
      <div className="field">
        <span>{t('tmKind')}</span>
        <Select<AccessKind>
          label={t('tmKind')}
          value={kind}
          options={(kinds.includes(kind) ? kinds : [kind, ...kinds]).map((item) => ({
            value: item,
            label: t(item === 'admin' ? 'tmAdmin' : item === 'none' ? 'tmNone' : levelLabel[item]),
          }))}
          change={(next) => update(forKind(view, value, next))}
        />
      </div>
      {canAdminister(view.organization) && choosesArea(value) && kind !== 'customer' && (
        <Check
          label={t('tmBilling')}
          checked={value.billing}
          change={(billing) => update({ ...value, billing })}
        />
      )}
    </>
  )
}

export function AreaFields(props: Props) {
  const { t, view, value, update } = props
  const areas = scopes(view).filter((item) => item !== 'none')
  const options: { value: Permission['scope']; label: string }[] = areas.map((item) => ({
    value: item,
    label: t(scope[item]),
  }))
  if (!areas.some((item) => item === value.scope))
    options.unshift({ value: value.scope, label: t('tmMissing') })
  const targets = value.scope === 'site' || value.scope === 'customer'
  return (
    <>
      <div className="field">
        <span>{t('sites')}</span>
        <Select
          label={t('sites')}
          value={value.scope}
          options={options}
          change={(next) => update(forScope(next, value))}
        />
        {!targets && <span className="sub">{t(scopeHelp[value.scope])}</span>}
      </div>
      {targets && <Targets key={value.scope} {...props} />}
    </>
  )
}
