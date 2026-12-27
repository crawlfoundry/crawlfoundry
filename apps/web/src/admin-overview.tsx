import { Button, Icon, Panel, type SymbolName } from '@crawlfoundry/ui'
import { linkedSource } from './admin-checks.ts'
import type { AdminProblem, AdminSection, Check } from './admin-checks.ts'
import { mailFailures } from './mail-store.ts'
import { Refresh, StateText, Stamp, Two, useEventText } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import { lastBackup } from './backup-state.ts'
import { displayDate, useSessionPage } from './context.ts'
import { providerNames } from './provider-store.ts'
import { euro } from './order-money.tsx'
import { ProviderLink } from './provider-link.tsx'
import { accessPage, providerLinks, type ProviderPages } from './provider-links.ts'
import { problemPage } from './provider-problem.ts'
import { SetupTiles } from './setup-tiles.tsx'

function Problem({ problem, first, admin }: { problem: AdminProblem; first: boolean; admin: Admin }) {
  const { t, locale, go, href } = useSessionPage()
  const search = { s: problem.section }
  const values = {
    name: problem.provider ? t(providerNames[problem.provider]) : '',
    at: displayDate(problem.at, locale),
    used: euro(problem.used ?? 0, locale),
    limit: euro(problem.limit ?? 0, locale),
    file: problem.file ?? '',
    reason: t(mailFailures[admin.mail?.test?.failure ?? 'unavailable']),
  }
  // A refused access is renewed at the provider, an empty account is topped up there.
  const pages: ProviderPages | null = problem.provider ? providerLinks[problem.provider] : null
  const access = pages && problem.title === 'adProviderAuth' && accessPage(pages)
  const settle = access
    ? { page: access }
    : problemPage(pages, problem.title === 'adProviderEmpty' ? 'balance' : undefined)
  return (
    <li>
      <span className={'ad-mark-tone ' + problem.tone}>
        <Icon name="error" />
      </span>
      <Two top={t(problem.title, values)} sub={t(problem.effect, values)} />
      <span className="ad-end">
        {pages && settle && <ProviderLink t={t} to={pages} {...settle} />}
        <Button
          variant={first ? 'primary' : 'plain'}
          href={href('/betreiber', search)}
          onClick={() => go('/betreiber', search)}
        >
          {t(problem.section === 'providers' && problem.id !== 'market' ? 'adFixAccess' : 'adOpen')}
        </Button>
      </span>
    </li>
  )
}

export function AdminOverview({ admin }: { admin: Admin }) {
  const { t, locale, go, href } = useSessionPage()
  const { checks, status, providers } = admin
  const named = useEventText()
  const saved = lastBackup(admin.backup, status).at
  const count = providers
    ? providers.items.length + providers.fallback.length + (linkedSource(admin.connect.view) ? 1 : 0)
    : undefined
  const lines: { icon: SymbolName; top: string; sub: string; check: Check; to: AdminSection }[] = [
    {
      icon: 'monitor',
      top: t('adServices'),
      sub: t('adServicesText'),
      check: checks.services,
      to: 'system',
    },
    {
      icon: 'shield',
      top: t('opBackup'),
      sub: saved ? t('adLastBackup', { at: displayDate(saved, locale) }) : t('noBackup'),
      check: checks.backup,
      to: 'system',
    },
    {
      icon: 'plug',
      top: t('adProviders'),
      sub: count === undefined ? t('adData') : t('adProvidersText', { count }),
      check: checks.providers,
      to: 'providers',
    },
    {
      icon: 'mail',
      top: t('mailTitle'),
      sub: admin.mail?.host ?? t('adMailText'),
      check: checks.mail,
      to: 'providers',
    },
  ]
  return (
    <>
      <Panel title={t('adTodo')} tools={<Refresh admin={admin} />}>
        {checks.problems.length > 0 ? (
          <ul className="ad-rows ad-problems">
            {checks.problems.map((problem, index) => (
              <Problem key={problem.id} problem={problem} first={index === 0} admin={admin} />
            ))}
          </ul>
        ) : (
          <div className="ad-calm" role="status">
            <span className={'ad-mark-tone ' + (checks.complete ? 'teal' : 'amber')}>
              <Icon name={checks.complete ? 'done' : 'error'} />
            </span>
            <Two
              top={t(checks.complete ? 'adCalm' : 'adPartly')}
              sub={t(checks.complete ? 'adCalmText' : 'adPartlyText')}
            />
          </div>
        )}
      </Panel>
      <SetupTiles />
      <div className="ad-two">
        <Panel title={t('adRunning')}>
          <ul className="ad-rows ad-links">
            {lines.map((line) => (
              <li key={line.top}>
                <Button
                  variant="row"
                  icon={line.icon}
                  href={href('/betreiber', { s: line.to })}
                  onClick={() => go('/betreiber', { s: line.to })}
                >
                  <Two top={line.top} sub={line.sub} />
                  <span className="ad-end">
                    <StateText check={line.check} />
                  </span>
                  <Icon name="next" />
                </Button>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={t('adEvents')}>
          <ul className="ad-rows">
            {(status?.events ?? []).slice(0, 4).map((record, index) => (
              <li key={index}>
                <span>{named(record)}</span>
                <span className="ad-end sub">
                  <Stamp at={record.at} />
                </span>
              </li>
            ))}
            {!status?.events.length && <li className="sub">{t(status ? 'adNoEvents' : 'adUnread')}</li>}
          </ul>
        </Panel>
      </div>
    </>
  )
}
