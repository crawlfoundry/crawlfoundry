import './account-menu.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { BareInput, Button, Icon, menuPopover, type SymbolName } from '@crawlfoundry/ui'
import { useQuery } from '@tanstack/react-query'
import { useAppearance } from './appearance.tsx'
import { api } from './api.ts'
import { useSessionPage, type Route, type Search } from './context.ts'
import { organizationLabel, organizationPlace } from './organization-places.ts'
import { roleLabel } from './team-access.ts'

// As many organizations as the menu shows at once. With more of them a field finds the others.
const room = 7

function destination(org: Organization): Route {
  if (org.level === 'customer') return organizationPlace(org)
  return org.scope === 'none' && org.billing ? '/org/guthaben' : '/dashboard'
}

function Row({
  icon,
  name,
  small,
  end,
  ...props
}: {
  icon: SymbolName
  name: string
  small?: string | undefined
  end?: SymbolName | undefined
  title?: string | undefined
  href?: string
  checked?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const { checked, ...rest } = props
  return (
    <Button
      variant="row"
      icon={icon}
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      tabIndex={-1}
      {...rest}
    >
      <span className="account-row">
        <span className="truncate">{name}</span>
        {small && <small className="sub truncate">{small}</small>}
      </span>
      {end && <Icon name={end} />}
    </Button>
  )
}

function Choice<T extends string>({
  label,
  failed,
  value,
  options,
  change,
}: {
  label: string
  // Why the account does not know the choice. It takes the place of the label.
  failed?: string | undefined
  value: T
  options: { value: T; label: string; icon?: SymbolName }[]
  change: (value: T) => void
}) {
  const { t } = useSessionPage()
  return (
    <div className="account-choose" role="group" aria-label={label}>
      <span className={failed ? 'bad' : undefined} role={failed ? 'alert' : undefined} title={failed}>
        {failed ? t('acNotSaved') : label}
      </span>
      <span className="segment">
        {options.map((option) => (
          <Button
            key={option.value}
            variant="ghost"
            icon={option.icon}
            role="menuitemradio"
            aria-checked={option.value === value}
            aria-label={option.label}
            title={option.icon ? option.label : undefined}
            tabIndex={-1}
            active={option.value === value}
            onClick={() => change(option.value)}
          >
            {option.icon ? null : option.label}
          </Button>
        ))}
      </span>
    </div>
  )
}

function Appearances() {
  const { t, locale, theme } = useSessionPage()
  const { choose, failed } = useAppearance()
  const why = (part: 'locale' | 'theme') =>
    failed?.part === part ? t('acNotSavedWhy', { reason: t(failed.message) }) : undefined
  return (
    <div className="account-group">
      <Choice
        label={t('display')}
        failed={why('theme')}
        value={theme}
        options={[
          { value: 'light', label: t('acLight'), icon: 'sun' },
          { value: 'dark', label: t('acDark'), icon: 'moon' },
          { value: 'system', label: t('acAsDevice'), icon: 'monitor' },
        ]}
        change={(next) => choose({ theme: next })}
      />
      <Choice
        label={t('acLanguage')}
        failed={why('locale')}
        value={locale}
        options={[
          { value: 'de', label: 'Deutsch' },
          { value: 'en', label: 'English' },
        ]}
        change={(next) => choose({ locale: next })}
      />
    </div>
  )
}

function Organizations({
  list,
  current,
  back,
  open,
}: {
  list: Organization[]
  current: Organization | undefined
  back: () => void
  open: (route: Route, search?: Search) => { href: string; onClick: () => void }
}) {
  const { t, data } = useSessionPage()
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLocaleLowerCase()
  const search = list.length > room
  const hits = list.filter((o) => o.name.toLocaleLowerCase().includes(wanted))
  // The open one stays in sight, however many there are.
  if (search) hits.sort((a, b) => Number(b === current) - Number(a === current))
  const shown = hits.slice(0, search ? room - 2 : room)
  const more = hits.length - shown.length
  return (
    <>
      <Button variant="row" icon="left" className="account-back" onClick={back}>
        <strong>{t('acSwitch')}</strong>
      </Button>
      {search && (
        <label className="account-find">
          <Icon name="search" />
          <span className="sr">{t('acFindOrg')}</span>
          <BareInput
            value={query}
            placeholder={t('acFindOrg')}
            onChange={(event) => setQuery(event.currentTarget.value)}
            // In a field these two move the cursor.
            onKeyDown={(event) => {
              if (event.key === 'Home' || event.key === 'End') event.stopPropagation()
            }}
          />
        </label>
      )}
      {hits.length > 0 && (
        <div role="menu" aria-label={t('orgSelect')} className={search ? 'account-many' : undefined}>
          <div className="account-group" role="group">
            {shown.map((o) => (
              <Row
                key={o.organizationId}
                icon="org"
                name={o.name}
                title={o.name}
                small={
                  roleLabel(o, t) +
                  ' · ' +
                  t('acSites', {
                    n: data.sites.filter((s) => s.organizationId === o.organizationId).length,
                  })
                }
                checked={o === current}
                end={o === current ? 'check' : undefined}
                {...open(destination(o), { org: o.organizationId })}
              />
            ))}
          </div>
        </div>
      )}
      {search && (
        <p className={'account-rest sub' + (hits.length ? '' : ' none')} role="status">
          {more > 0 ? t('acMoreOrgs', { n: more }) : hits.length ? '' : t('acNoOrg')}
        </p>
      )}
      {data.directory?.canCreate && (
        <div role="menu" aria-label={t('acNewOrg')} className="account-group">
          <Row icon="plus" name={t('acNewOrg')} {...open('/organisation/neu')} />
        </div>
      )}
    </>
  )
}

const initials = (name: string) =>
  name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

function Main({
  list,
  current,
  turn,
  open,
}: {
  list: Organization[]
  current: Organization | undefined
  turn: () => void
  open: (route: Route, search?: Search) => { href: string; onClick: () => void }
}) {
  const { t, data, feed, site } = useSessionPage()
  const [leaving, setLeaving] = useState(false)
  const { directory, identity } = data
  const name = current?.name ?? site?.organization
  const role = current && roleLabel(current, t)
  const org = current?.organizationId ?? site?.organizationId
  return (
    <div role="menu" aria-label={t('account')}>
      {name && (
        <div className="account-group">
          {list.length > 1 ? (
            <Row icon="org" name={name} small={role} end="switch" title={t('acSwitch')} onClick={turn} />
          ) : (
            <div className="account-still">
              <Icon name="org" />
              <span className="account-row">
                <span className="truncate" title={name}>
                  {name}
                </span>
                {role && <small className="sub">{role}</small>}
              </span>
            </div>
          )}
        </div>
      )}
      <div className="account-group">
        <Row icon="user" name={t('acMine')} title={t('acMineWhat')} {...open('/konto')} />
        {name && (
          <Row
            icon="team"
            name={directory ? organizationLabel(current, t) : t('organization')}
            {...open(directory ? organizationPlace(current) : '/organisation', { org })}
          />
        )}
        {directory?.operator && (
          <Row icon="shield" name={t('adArea')} title={t('adAreaWhat')} {...open('/betreiber')} />
        )}
      </div>
      <Appearances />
      <div className="account-group">
        <Row
          icon={leaving ? 'loading' : 'logout'}
          name={t('signOut')}
          disabled={leaving}
          onClick={() => {
            setLeaving(true)
            feed.signOut(identity.session, () => setLeaving(false))
          }}
        />
      </div>
    </div>
  )
}

// Who I am, where I am and what I can set, each once. The button is the last one of the top bar.
export function AccountMenu() {
  const { t, data, generation, search, site, go, href } = useSessionPage()
  const menu = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState(false)
  const [switching, setSwitching] = useState(false)
  const turned = useRef(false)
  const { name, session } = data.identity
  // Read ahead when the pointer or the focus reaches the button.
  const email = useQuery({
    queryKey: ['account-mail', session, generation],
    queryFn: async ({ signal }) => (await api.account(session, signal)).email,
    enabled: opened,
    retry: false,
  }).data
  const list = data.directory?.organizations.filter((o) => o.scope !== 'none' || o.billing) ?? []
  const current =
    list.find((o) => o.organizationId === (search.org ?? site?.organizationId)) ??
    (list.length === 1 ? list[0] : undefined)
  const turn = (to: boolean) => {
    turned.current = true
    setSwitching(to)
  }
  // An open menu stays at its button when the window changes its size.
  useEffect(() => {
    const place = () => {
      const pop = menu.current
      const anchor = pop?.previousElementSibling?.getBoundingClientRect()
      if (!pop || !anchor) return
      pop.style.top = anchor.bottom + 4 + 'px'
      pop.style.left = Math.max(8, anchor.right - pop.offsetWidth) + 'px'
    }
    addEventListener('resize', place)
    return () => removeEventListener('resize', place)
  }, [])
  // The other half starts at its first entry, and the way back at the one that led there.
  useEffect(() => {
    if (!turned.current) return
    turned.current = false
    menu.current?.querySelector<HTMLElement>('.account-find input, [role^="menuitem"]')?.focus()
  }, [switching])
  const open = (route: Route, target?: Search) => ({
    href: href(route, target),
    onClick: () => {
      menu.current?.hidePopover()
      go(route, target)
    },
  })
  const face = initials(name)
  const parts: { list: Organization[]; current: Organization | undefined; open: typeof open } = {
    list,
    current,
    open,
  }
  let content: ReactNode
  if (switching) content = <Organizations {...parts} back={() => turn(false)} />
  else
    content = (
      <>
        <div className="account-who">
          <span className="account-face" aria-hidden="true">
            {face}
          </span>
          <span className="account-row">
            <strong className="truncate" title={name}>
              {name}
            </strong>
            <small className="sub truncate" title={email}>
              {email ?? '\u00a0'}
            </small>
          </span>
        </div>
        <Main {...parts} turn={() => turn(true)} />
      </>
    )
  return (
    <>
      <Button
        className="avatar"
        variant="ghost"
        aria-label={t('account') + ' · ' + face}
        title={t('account')}
        aria-haspopup="menu"
        onPointerEnter={() => setOpened(true)}
        onFocus={() => setOpened(true)}
        onClick={() => {
          setOpened(true)
          menu.current?.togglePopover()
        }}
      >
        {face}
      </Button>
      <div
        ref={menu}
        className="pop account-menu"
        {...menuPopover}
        role={undefined}
        onKeyDown={(event) => {
          if (switching && event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement))
            turn(false)
          else menuPopover.onKeyDown(event)
        }}
        onToggle={(event) => {
          menuPopover.onToggle(event)
          if (event.newState === 'closed') setSwitching(false)
          else event.currentTarget.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
        }}
      >
        {content}
      </div>
    </>
  )
}
