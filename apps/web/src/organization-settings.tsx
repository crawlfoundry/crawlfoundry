import { useState } from 'react'
import { canAdminister, CreateOrganization } from '@crawlfoundry/contracts/organization'
import { Button, Check, Field, PageHeader, Notice, Panel } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { WebsiteConnections } from './organization-connections.tsx'
import { ConnectionPanel } from './connections.tsx'
import { ResultPanel } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { directoryApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { Instance } from './instance.tsx'
import { useSiteOptions } from './site-options.ts'
import { TransferPanel } from './site-transfer.tsx'
import { slugApi } from './address-book.ts'
import { pendingView } from './paths.ts'
import { SlugPanel } from './slug-dialog.tsx'

export function CreateGroup() {
  const { t, data, feed, path } = useSessionPage()
  const [name, setName] = useState('')
  const [domain, setDomain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const input = CreateOrganization.safeParse({ name, domain })
  async function create() {
    if (!input.success || busy) return
    setBusy(true)
    try {
      const result = await directoryApi.create(data.identity.session, input.data.name, input.data.domain)
      // The new organization gets its address from the next session data, so the
      // view waits in the address module until that has loaded (paths.ts).
      pendingView.set('/org', { org: result.organizationId })
      feed.restart()
    } catch (e) {
      setError(errorLabel(e))
      setBusy(false)
    }
  }
  if (!data.directory?.canCreate) return null
  return (
    <div className="stack">
      {path === '/organisation/neu' && <PageHeader title={t('orgNew')} />}
      <Panel title={path === '/organisation/neu' ? undefined : t('orgNew')}>
        <form
          className="org-form"
          onSubmit={(e) => {
            e.preventDefault()
            create().catch(feed.fail)
          }}
        >
          <p className="sub">{t('orgNewHint')}</p>
          <Field
            label={t('orgSettingsName')}
            type="text"
            maxLength={120}
            value={name}
            change={setName}
          />
          <Field
            label={t('orgCreateDomain')}
            type="text"
            maxLength={253}
            value={domain}
            change={setDomain}
          />
          <p className="sub">
            {input.success ? t('domainAs', { domain: input.data.domain }) : t('domainHint')}
          </p>
          <p className="sub">{t('orgCreateConfirm')}</p>
          {error && <Notice alert title={t(error)} />}
          <div className="actions">
            <Button type="submit" variant="primary" icon="plus" disabled={busy || !input.success}>
              {t('orgNew')}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  )
}

function General({ page, transferActive }: { page: OrganizationPage; transferActive: boolean }) {
  const {
    t,
    view: { organization: o },
    change,
  } = page
  const [draft, setDraft] = useState<{ original: string; value: string }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Label>()
  const name = draft?.value ?? o.name
  const outdated = draft !== undefined && draft.original !== o.name
  const unchanged = name.trim() === o.name
  async function rename() {
    if (busy || !name.trim() || unchanged || outdated) return
    setBusy(true)
    try {
      await change({ action: 'rename', name: name.trim() })
      setDraft(undefined)
      setMessage('orgSaved')
    } catch (e) {
      setMessage(errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel title={t('orgGeneral')}>
      <form
        className="org-form"
        onSubmit={(e) => {
          e.preventDefault()
          rename().catch(page.feed.fail)
        }}
      >
        <Field
          label={t('orgSettingsName')}
          type="text"
          maxLength={120}
          value={name}
          disabled={busy}
          change={(value) => {
            setDraft({ original: draft?.original ?? o.name, value })
            setMessage(undefined)
          }}
        />
        <p className="sub">{t('orgSettingsNameHint')}</p>
        {outdated && (
          <Notice
            title={t('saveConflict')}
            action={<Button onClick={() => setDraft(undefined)}>{t('ssDiscard')}</Button>}
          />
        )}
        {message && message !== 'orgSaved' && <Notice alert title={t(message)} />}
        <div className="actions org-form-footer">
          <span className="sub" role="status">
            {message === 'orgSaved' ? t('orgSaved') : unchanged ? t('unchanged') : ''}
          </span>
          <Button
            type="submit"
            variant={transferActive ? 'plain' : 'primary'}
            disabled={!name.trim() || busy || unchanged || outdated}
          >
            {t('save')}
          </Button>
        </div>
      </form>
    </Panel>
  )
}

function OrganizationConnections({ page }: { page: OrganizationPage }) {
  const prefs = useSiteOptions()
  const { t } = page
  return (
    <ResultPanel query={prefs}>
      {(settings) =>
        settings.canManage ? (
          <>
            <ConnectionPanel organization owner={settings.owner} />
            <WebsiteConnections page={page} />
          </>
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}

export function OrganizationSettings({ hasSite, ...page }: OrganizationPage & { hasSite: boolean }) {
  const [transferActive, setTransferActive] = useState(false)
  const {
    t,
    view: { organization: o },
    go,
    search,
    data,
    href,
  } = page
  const org = o.organizationId
  const admin = canAdminister(o)
  const section =
    search.s === 'connections' || !admin
      ? 'connections'
      : search.s === 'account' && data.directory?.canCreate
        ? 'account'
        : 'general'
  return (
    <div className="stack">
      <PageHeader title={t('orgHeading')} />
      <div className="org-options">
        <nav aria-label={t('orgManage')}>
          {admin && (
            <Button
              variant="row"
              icon="org"
              active={section === 'general'}
              href={href('/org/einstellungen', { org })}
              onClick={() => go('/org/einstellungen', { org })}
            >
              {t('orgGeneral')}
            </Button>
          )}
          {hasSite && (
            <Button
              variant="row"
              icon="plug"
              active={section === 'connections'}
              href={href('/org/einstellungen', { org, s: 'connections' })}
              onClick={() => go('/org/einstellungen', { org, s: 'connections' })}
            >
              {t('orgContact')}
            </Button>
          )}
          {admin && (
            <Button
              variant="row"
              icon="team"
              href={href('/org/kunden', { org })}
              onClick={() => go('/org/kunden', { org })}
            >
              {t('orgClients')}
            </Button>
          )}
          {o.billing && (
            <Button
              variant="row"
              icon="wallet"
              href={href('/org/guthaben', { org })}
              onClick={() => go('/org/guthaben', { org })}
            >
              {t('orgUsage')}
            </Button>
          )}
          {data.directory?.canCreate && admin && (
            <Button
              variant="row"
              icon="plus"
              active={section === 'account'}
              href={href('/org/einstellungen', { org, s: 'account' })}
              onClick={() => go('/org/einstellungen', { org, s: 'account' })}
            >
              {t('orgNew')}
            </Button>
          )}
        </nav>
        <div className="stack">
          {section === 'connections' ? (
            hasSite ? (
              <OrganizationConnections page={page} />
            ) : (
              <Notice title={t('noSites')} />
            )
          ) : section === 'account' ? (
            <CreateGroup />
          ) : (
            <>
              <General page={page} transferActive={transferActive} />
              <SlugPanel
                kind="organization"
                slug={
                  // The organization view carries no slug, the session directory does.
                  data.directory?.organizations.find((x) => x.organizationId === org)?.slug ?? o.slug
                }
                canManage={admin}
                save={(value) =>
                  slugApi(data.identity.session).renameOrganization(
                    o.organizationId,
                    o.accessRevision,
                    value,
                  )
                }
              />
              {o.role === 'owner' && <TransferPanel org={o} dialogActive={setTransferActive} />}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function Operator() {
  const { t, data, feed } = useSessionPage()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const { identity, directory } = data
  if (!directory?.operator) return <Notice title={t('notAvailable')} />
  async function allow(enabled: boolean) {
    setBusy(true)
    setError(undefined)
    try {
      await directoryApi.allow(identity.session, enabled)
      feed.refresh()
    } catch (e) {
      setError(errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack">
      <PageHeader title={t('operator')} />
      <Panel title={t('orgCreationPolicy')}>
        <div className="feature-pad stack">
          <Check
            label={t('orgCreationAllow')}
            checked={directory.canCreate}
            change={(enabled) => {
              allow(enabled).catch(feed.fail)
            }}
            disabled={busy}
          />
          {error && <Notice alert title={t(error)} />}
        </div>
      </Panel>
      <Instance />
    </div>
  )
}
