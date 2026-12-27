import { useState, type ReactNode } from 'react'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { useClosures } from './closure-api.ts'
import { ClosureDialog, RestoreDialog, type Back } from './closure-dialogs.tsx'
import { displayDate, usePage } from './context.ts'
import { GiveDialog } from './site-handover-give.tsx'
import { useHandovers } from './site-handover-parts.tsx'
import { SettingsSection } from './site-settings-form.tsx'

function End({
  icon,
  title,
  text,
  danger = false,
  action,
}: {
  icon: SymbolName
  title: string
  text: string
  danger?: boolean
  action?: ReactNode
}) {
  return (
    <li>
      <span className="end-mark" data-danger={danger}>
        <Icon name={icon} />
      </span>
      <div>
        <strong>{title}</strong>
        <span className="sub">{text}</span>
      </div>
      {action}
    </li>
  )
}

// The three ways a website leaves: to somebody else, into the archive, into the trash.
export function SiteEndCard({ org }: { org: Organization }) {
  const { t, locale, site, go } = usePage()
  const [open, setOpen] = useState<'give' | 'archive' | 'delete'>()
  const [back, setBack] = useState<Back>()
  const archived = !!site.archived
  const owner = org.role === 'owner'
  const removes = canAdminister(org)
  const entry = useHandovers(org, owner && !archived).find(
    (item) => item.direction === 'outgoing' && item.scope.workspaceId === site.workspaceId,
  )
  const closures = useClosures(archived ? org : undefined)
  const own = closures.data?.items.find((item) => item.kind === 'site' && item.id === site.workspaceId)
  const target = { kind: 'site', id: site.workspaceId, name: site.domain } as const
  const close = () => setOpen(undefined)

  function handover() {
    if (archived) return { text: t('hoTileArchived') }
    if (!owner) return { text: t('hoTileOwner') }
    const button = (label: 'hoTile' | 'hoLook' | 'hoStepConfirm', first = false) => (
      <Button variant={first ? 'primary' : 'plain'} onClick={() => setOpen('give')}>
        {t(label)}
      </Button>
    )
    if (!entry) return { text: t('hoTileText'), action: button('hoTile') }
    const { recipient } = entry
    if (!recipient)
      return {
        text: t('hoTileWait', { date: displayDate(entry.expiresAt, locale) }),
        action: button('hoLook'),
      }
    return {
      text: t('hoTileClaimed', { name: recipient.name, organization: recipient.organization }),
      action: button(entry.own ? 'hoStepConfirm' : 'hoLook', entry.own),
    }
  }
  return (
    <SettingsSection title={t('ssEnd')}>
      <ul className="site-ends">
        <End icon="compare" title={t('hoTile')} {...handover()} />
        {archived ? (
          <End
            icon="folder"
            title={t('ssArchived')}
            // What went along with its client or organization comes back with it.
            text={t(!own && closures.data ? 'ssArchivedWith' : 'ssArchivedText')}
            action={
              own?.canRestore && (
                <Button
                  variant="primary"
                  onClick={() =>
                    setBack({ ...target, state: own.state, dueAt: own.dueAt, sites: own.sites })
                  }
                >
                  {t('arcRestore')}
                </Button>
              )
            }
          />
        ) : (
          <End
            icon="folder"
            title={t('arcDo')}
            text={t('ssArchiveText')}
            action={<Button onClick={() => setOpen('archive')}>{t('arcDo')}</Button>}
          />
        )}
        <End
          icon="trash"
          danger
          title={t('arcDelete')}
          text={t(removes ? 'arcCardDeleteText' : 'arcCardDeleteAsk')}
          action={
            removes && (
              <Button className="closure-danger" onClick={() => setOpen('delete')}>
                {t('arcDelete')}
              </Button>
            )
          }
        />
      </ul>
      {open === 'give' && <GiveDialog org={org} entry={entry} close={close} />}
      {(open === 'archive' || open === 'delete') && (
        <ClosureDialog
          key={open}
          step={open}
          org={org}
          target={target}
          reachable={!archived}
          close={close}
          // An archived website stays readable.
          after={() => {
            if (open === 'delete') go('/dashboard')
          }}
        />
      )}
      {back && <RestoreDialog org={org} target={back} close={() => setBack(undefined)} />}
    </SettingsSection>
  )
}
