import { useEffect, useState, type ReactNode } from 'react'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import { Button, Field, Notice } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { ArchivePage } from './closure-archive.tsx'
import { ArchivedNotice, CloseCard } from './closure-card.tsx'
import { ChatPanel } from './chat-settings.tsx'
import { ConnectedPanel } from './connect-installations.tsx'
import { useSessionPage, type Search } from './context.ts'
import { OrganizationConnections } from './organization-connections.tsx'
import { ExportStyle } from './export-style.tsx'
import { GithubSettings } from './github-settings.tsx'
import { ResultPanel } from './feature-state.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { ModuleSettings } from './module-settings.tsx'
import { screenModule } from './screen-module.tsx'
import { SettingsFrame } from './site-settings-frame.tsx'
import { SettingDialog, SettingRow, SettingsSection } from './site-settings-form.tsx'
import { CopyIcon } from './site-settings-rows.tsx'
import { useSiteOptions } from './site-options.ts'
import { slugApi } from './address-book.ts'
import { SlugPanel } from './slug-dialog.tsx'

const ProgramSettings = screenModule<{ organization: Organization }>(() =>
  import('./program-list.tsx').then((m) => m.ProgramSettings),
)

function General({ page }: { page: OrganizationPage }) {
  const {
    t,
    view: { organization: o },
    change,
  } = page
  const [draft, setDraft] = useState<{ original: string; value: string }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Label>()
  const outdated = draft !== undefined && draft.original !== o.name
  const name = draft?.value.trim() ?? ''
  async function rename() {
    setBusy(true)
    setMessage(undefined)
    try {
      await change({ action: 'rename', name })
      setDraft(undefined)
      setMessage('orgSaved')
    } catch (e) {
      setMessage(errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsSection
      title={t('organization')}
      subtitle={t('orgSettingsNameHint')}
      tools={<CopyIcon text={o.organizationId} label={t('ssOrgIdCopy')} />}
    >
      <SettingRow
        label={t('orgSettingsName')}
        value={o.name}
        hint={!draft && message === 'orgSaved' && <span role="status">{t(message)}</span>}
        action={
          <Button
            icon="edit"
            onClick={() => {
              setMessage(undefined)
              setDraft({ original: o.name, value: o.name })
            }}
          >
            {t('ssEditName')}
          </Button>
        }
      />
      {draft && (
        <SettingDialog
          title={t('ssEditName')}
          close={() => {
            setDraft(undefined)
            setMessage(undefined)
          }}
          save={() => {
            rename().catch(page.feed.fail)
          }}
          busy={busy}
          blocked={!name || name === o.name || outdated}
          notice={
            outdated ? (
              <Notice
                title={t('saveConflict')}
                action={
                  <Button onClick={() => setDraft({ original: o.name, value: o.name })}>
                    {t('discardAndLoad')}
                  </Button>
                }
              />
            ) : (
              message && <Notice alert title={t(message)} />
            )
          }
        >
          <Field
            label={t('orgSettingsName')}
            type="text"
            maxLength={120}
            value={draft.value}
            change={(value) => {
              setDraft({ original: draft.original, value })
              setMessage(undefined)
            }}
          />
        </SettingDialog>
      )}
    </SettingsSection>
  )
}

function ConnectionSection({ page }: { page: OrganizationPage }) {
  const prefs = useSiteOptions()
  const { t } = page
  return (
    <ResultPanel query={prefs}>
      {(settings) =>
        settings.canManage ? (
          <OrganizationConnections page={page} owner={settings.owner} />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}

type OrganizationSection =
  'general' | 'modules' | 'connections' | 'agents' | 'github' | 'exports' | 'connect' | 'archive'
// People who invite but do not administer see the connections only.
function organizationSection(o: Organization, s: Search['s'], sells: boolean): OrganizationSection {
  if (s === 'github') return s
  if (s === 'archive') return s
  if (s === 'agents' && o.role === 'owner') return s
  if (s === 'connections' || !canAdminister(o)) return 'connections'
  if (s === 'connect' && sells && o.role === 'owner') return s
  return s === 'modules' || (s === 'exports' && o.pdfStyle) ? s : 'general'
}

export function OrganizationSettingsFrame({
  organization: o,
  children,
}: {
  organization: Organization
  children: ReactNode
}) {
  const { search, data, go, sellsConnect } = useSessionPage()
  // Creating an organization opens a dialog. The former address leads to it.
  const creating = search.s === 'account' && !!data.directory?.canCreate
  useEffect(() => {
    if (creating) go('/organisation/neu', {}, true)
  }, [creating, go])
  return (
    <SettingsFrame
      point={{
        path: '/org/einstellungen',
        section: organizationSection(o, search.s, sellsConnect),
        org: o.organizationId,
      }}
    >
      {children}
    </SettingsFrame>
  )
}

export function OrganizationSettings({ hasSite, ...page }: OrganizationPage & { hasSite: boolean }) {
  const {
    t,
    view: { organization: o },
    search,
    data,
  } = page
  const { sellsConnect } = useSessionPage()
  const section = organizationSection(o, search.s, sellsConnect)
  if (section === 'archive') return <ArchivePage page={page} />
  const target = { kind: 'organization', id: o.organizationId, name: o.name } as const
  // Its name and address stay as they are until it is restored.
  const member = data.directory?.organizations.find((x) => x.organizationId === o.organizationId)
  if (member?.archived)
    return (
      <>
        <ArchivedNotice org={o} />
        <CloseCard org={o} target={target} archived />
      </>
    )
  if (section === 'connect') return <ConnectedPanel organization={o} />
  if (section === 'agents') return <ProgramSettings t={t} organization={o} />
  if (section === 'exports' && o.pdfStyle) return <ExportStyle page={page} current={o.pdfStyle} />
  if (section === 'github') return <GithubSettings page={page} />
  if (section !== 'general') {
    if (!hasSite) return <Notice title={t('noSites')} />
    if (section === 'connections') return <ConnectionSection page={page} />
    return (
      <>
        <ModuleSettings />
        <ChatPanel org={o} />
      </>
    )
  }
  return (
    <>
      <General page={page} />
      <SlugPanel
        slugWindow={member?.slugWindow ?? o.slugWindow}
        slug={
          // The organization view carries no slug, the session directory does.
          member?.slug ?? o.slug
        }
        save={(value) =>
          slugApi(data.identity.session).renameOrganization(o.organizationId, o.accessRevision, value)
        }
      />
      <CloseCard org={o} target={target} />
    </>
  )
}
