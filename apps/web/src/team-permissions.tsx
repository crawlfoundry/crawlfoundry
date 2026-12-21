import { useState } from 'react'
import { canAdminister, type Permission, type TeamView } from '@crawlfoundry/contracts/organization'
import { Badge, Check, Field, Select } from '@crawlfoundry/ui'
import type { Translate } from './messages.ts'
import {
  administrator,
  choices,
  forLevel,
  forScope,
  levels,
  scopes,
  type Access,
} from './team-access.ts'

const role = { owner: 'tmOwner', admin: 'tmAdmin', member: 'tmMember' } as const
const level = { manage: 'tmManage', edit: 'tmEdit', read: 'tmRead', customer: 'tmCustomer' } as const
const help = {
  manage: 'tmManageHelp',
  edit: 'tmEditHelp',
  read: 'tmReadHelp',
  customer: 'tmCustomerHelp',
} as const
const scope = { all: 'tmAll', site: 'tmSites', customer: 'tmCustomers', none: 'tmNone' } as const
const scopeHelp = {
  all: 'tmAllHelp',
  site: 'tmSitesHelp',
  customer: 'tmCustomersHelp',
  none: 'tmNoneHelp',
} as const

export function roleLabel(access: Access, t: Translate) {
  if (access.role !== 'member') return t(role[access.role])
  return t(access.scope === 'none' ? 'tmNone' : level[access.level])
}

export function Role({ access, t }: { access: Access; t: Translate }) {
  const member = access.role === 'member'
  return (
    <div className="tm-role">
      <Badge tone={member ? 'neutral' : access.role === 'owner' ? 'teal' : 'blue'}>
        {t(role[access.role])}
      </Badge>
      {member && access.scope !== 'none' && <span>{t(level[access.level])}</span>}
      {member && access.scope !== 'none' && access.billing && <span>{t('tmBilling')}</span>}
    </div>
  )
}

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
      <div className="tm-checks">
        {filtered.map(({ id, name }) => (
          <Check
            key={id}
            label={name}
            checked={selected.has(id)}
            disabled={!selected.has(id) && selected.size >= 100}
            change={(on) =>
              update({
                ...value,
                targets: on ? [...value.targets, id] : value.targets.filter((target) => target !== id),
              })
            }
          />
        ))}
        {!filtered.length && <span className="sub">{t('tmNoMatch')}</span>}
      </div>
      <div className="sub">{t('tmSelection', { n: selected.size })}</div>
      {missing && <p role="alert">{t('tmMissing')}</p>}
    </fieldset>
  )
}

export function Permissions(props: Props) {
  const { t, view, value, update } = props
  const admin = canAdminister(view.organization)
  const areas = scopes(view)
  const options = areas.map((item) => ({ value: item, label: t(scope[item]) }))
  if (!areas.includes(value.scope)) options.unshift({ value: value.scope, label: t('tmMissing') })
  const targets = value.scope === 'site' || value.scope === 'customer'
  return (
    <>
      {admin && !props.memberOnly && (
        <div className="field">
          <span>{t('tmRole')}</span>
          <Select<Permission['role']>
            label={t('tmRole')}
            value={value.role}
            options={(['member', 'admin'] as const).map((item) => ({
              value: item,
              label: t(role[item]),
            }))}
            change={(next) => update(next === 'admin' ? administrator : forScope(areas[0] ?? 'site'))}
          />
        </div>
      )}
      {value.role === 'admin' ? (
        <p>{t('tmAdminHelp')}</p>
      ) : (
        <>
          <div className="field">
            <span>{t('tmScope')}</span>
            <Select
              label={t('tmScope')}
              value={value.scope}
              options={options}
              change={(next) => update(forScope(next, value))}
            />
            <span className="sub">{t(scopeHelp[value.scope])}</span>
          </div>
          {targets && <Targets key={value.scope} {...props} />}
          {value.scope !== 'none' && (
            <div className="field">
              <span>{t('tmLevel')}</span>
              <Select
                label={t('tmLevel')}
                value={value.level}
                options={levels
                  .filter((item) => admin || item !== 'manage')
                  .map((item) => ({ value: item, label: t(level[item]) }))}
                change={(next) => update(forLevel(value, next))}
              />
              <span className="sub">{t(help[value.level])}</span>
            </div>
          )}
          {admin && value.level !== 'customer' && (
            <div className="stack compact">
              <Check
                label={t('tmBilling')}
                checked={value.billing}
                disabled={value.scope === 'none'}
                change={(billing) => update({ ...value, billing })}
              />
              <span className="sub">{t('tmBillingHelp')}</span>
            </div>
          )}
        </>
      )}
    </>
  )
}
