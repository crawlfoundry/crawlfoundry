import { useState, type ReactNode } from 'react'
import { Badge, Brand, Button, Dialog, Icon, type SymbolName } from '@crawlfoundry/ui'
import { appReturn } from './admin-return.ts'
import type { AdminSection } from './admin-checks.ts'
import { api } from './api.ts'
import { useSessionPage } from './context.ts'
import { Appearance } from './appearance.tsx'
import type { Label } from './messages.ts'

type Entry = { section?: AdminSection; label: Label; icon: SymbolName }
const entries: Entry[] = [
  { label: 'overview', icon: 'dashboard' },
  { section: 'users', label: 'adUsers', icon: 'team' },
  { section: 'organizations', label: 'adOrganizations', icon: 'org' },
  { section: 'registration', label: 'rgTitle', icon: 'user' },
  { section: 'providers', label: 'adProviders', icon: 'plug' },
  { section: 'payments', label: 'payAdmin', icon: 'wallet' },
  { section: 'system', label: 'adSystem', icon: 'monitor' },
]

function useBack() {
  const { data, go, href } = useSessionPage()
  const [path, search] = appReturn(data.identity.subject)
  return { href: href(path, search), onClick: () => go(path, search) }
}

function Entries({
  section,
  count,
  variant,
  close,
}: {
  section: AdminSection | undefined
  count: number
  variant: 'row' | 'ghost'
  close?: () => void
}) {
  const { t, go, href } = useSessionPage()
  return entries.map((entry) => {
    const search = entry.section ? { s: entry.section } : {}
    return (
      <Button
        key={entry.label}
        variant={variant}
        icon={entry.icon}
        title={t(entry.label)}
        active={entry.section === section}
        aria-current={entry.section === section ? 'page' : undefined}
        href={href('/betreiber', search)}
        onClick={() => {
          close?.()
          go('/betreiber', search)
        }}
      >
        {t(entry.label)}
        {variant === 'row' && !entry.section && count > 0 && (
          <small className="nav-count" aria-label={t('adOpenProblems', { count })}>
            {count}
          </small>
        )}
      </Button>
    )
  })
}

// The same frame as in the app: rail, head and bottom bar, with its own entries and
// blue in place of teal. Where the app shows the website, it says what is managed.
export function AdminFrame({
  section,
  count,
  children,
}: {
  section: AdminSection | undefined
  count: number
  children: ReactNode
}) {
  const page = useSessionPage()
  const { t, go, href, data, feed, connected, search } = page
  const [collapsed, setCollapsed] = useState(false)
  const [account, setAccount] = useState(false)
  const back = useBack()
  // Connect belongs to the providers and has no entry of its own.
  const menu = section === 'connect' ? 'providers' : section
  const name = t(entries.find((entry) => entry.section === menu)?.label ?? 'overview')
  const initial = data.identity.name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
  return (
    <div className={'shell admin-shell' + (collapsed ? ' collapsed' : '')}>
      <Button className="skip" onClick={() => document.getElementById('main')?.focus()}>
        {t('content')}
      </Button>
      <aside>
        <Brand home={() => go('/betreiber')} href={href('/betreiber')} />
        <nav className="navigation" aria-label={t('adArea')}>
          <div className="nav-section">
            <Button variant="row" icon="left" title={t('adBack')} {...back}>
              {t('adBack')}
            </Button>
          </div>
          <div className="nav-section nav-context">
            <div className="active-site ad-place">
              <span className="site-mark" aria-hidden="true">
                <Icon name="monitor" />
              </span>
              <span className="cell-label">
                <strong>{t('adArea')}</strong>
                <span className="sub">{t('adWhole')}</span>
              </span>
            </div>
          </div>
          <div className="nav-section nav-features">
            <Entries section={menu} count={count} variant="row" />
          </div>
        </nav>
      </aside>
      <div className="body">
        <header className="top">
          <Button
            variant="ghost"
            icon="panel"
            aria-label={t(collapsed ? 'showNavigation' : 'hideNavigation')}
            className="desktop"
            onClick={() => setCollapsed(!collapsed)}
          />
          <Button variant="ghost" icon="left" className="mobile" aria-label={t('adBack')} {...back} />
          <div className="breadcrumb desktop">
            <Button variant="link" href={href('/betreiber')} onClick={() => go('/betreiber')}>
              {t('adArea')}
            </Button>
            <Icon name="next" />
            {menu && (section === 'connect' || (section === 'users' && search.entry)) ? (
              <Button
                variant="link"
                href={href('/betreiber', { s: menu })}
                onClick={() => go('/betreiber', { s: menu })}
              >
                {name}
              </Button>
            ) : (
              <strong>{name}</strong>
            )}
            {section === 'connect' && (
              <>
                <Icon name="next" />
                <strong>{t('cnTitle')}</strong>
              </>
            )}
          </div>
          <span className="mobile ad-title">
            <strong>{t('adArea')}</strong>
            <span className="sub">{t('adWhole')}</span>
          </span>
          <div className="utilities">
            <Appearance {...page} />
            <Button
              className="avatar"
              variant="ghost"
              aria-label={t('account') + ' · ' + initial}
              onClick={() => setAccount(true)}
            >
              {initial}
            </Button>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {!connected && (
            <div className="connection" role="status">
              <Badge tone="amber" icon="offline">
                {t('offline')}
              </Badge>
            </div>
          )}
          <div className="stack">{children}</div>
        </main>
      </div>
      <nav className="mobile bottom" aria-label={t('adArea')}>
        <Entries section={menu} count={count} variant="ghost" />
      </nav>
      {account && (
        <Dialog title={t('account')} close={() => setAccount(false)} closeLabel={t('close')} dismissible>
          <div className="stack">
            <strong>{data.identity.name}</strong>
            <Button variant="row" icon="user" href={href('/konto')} onClick={() => go('/konto')}>
              {t('account')}
            </Button>
            <Button
              icon="logout"
              onClick={() => {
                api.logout(data.identity.session).then(feed.restart).catch(feed.fail)
              }}
            >
              {t('signOut')}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
