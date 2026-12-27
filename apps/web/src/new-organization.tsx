import { useState } from 'react'
import { CreateOrganization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Notice } from '@crawlfoundry/ui'
import { api, errorLabel } from './api.ts'
import { DomainField } from './domain-field.tsx'
import { bareDomain, foundDomain } from './domain-input.ts'
import { useSessionPage } from './context.ts'
import { administered, SiteDialog } from './new-site.tsx'
import { directoryApi } from './organization-api.ts'
import { pendingView } from './paths.ts'

type Wanted = { name: string; domain: string }

// Someone else pays: an organization of its own. Whoever already manages one
// gets the way back to it, because a further client needs no organization.
export function NewOrganizationDialog({ close }: { close: () => void }) {
  const page = useSessionPage()
  const [site, addSite] = useState(false)
  return site ? (
    <SiteDialog page={page} close={close} />
  ) : (
    <OrganizationForm close={close} addSite={() => addSite(true)} />
  )
}

function OrganizationForm({ close, addSite }: { close: () => void; addSite: () => void }) {
  const { t, data, feed } = useSessionPage()
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ error: unknown; checked: boolean }>()
  const managed = administered({ data })
  const input = CreateOrganization.safeParse({ name: name.trim(), domain: foundDomain(text) ?? '' })
  const twin = input.data && data.sites.find((s) => sameSite(s, input.data.domain))
  function sameSite(site: { domain: string }, domain: string) {
    return bareDomain(site.domain) === bareDomain(domain)
  }
  // The answer can get lost after the organization exists. The session then
  // already names it, and a second attempt must not create another one.
  async function created(wanted: Wanted) {
    const now = await api.dashboard(new AbortController().signal)
    return now.sites.find(
      (site) =>
        site.organization === wanted.name &&
        sameSite(site, wanted.domain) &&
        !data.sites.some((known) => known.workspaceId === site.workspaceId),
    )?.workspaceId
  }
  async function create(wanted: Wanted) {
    let site: string | undefined
    try {
      const result = await directoryApi.create(data.identity.session, wanted.name, wanted.domain)
      site = result.workspaceId
    } catch (error) {
      const check = await created(wanted).then(
        (found) => ({ found }),
        () => undefined,
      )
      if (!check?.found) {
        setFailed({ error, checked: !!check })
        setBusy(false)
        return
      }
      site = check.found
    }
    // The new organization gets its address from the next session data, so the
    // view waits in the address module until that has loaded (paths.ts).
    pendingView.set(site ? '/audit' : '/dashboard', site ? { site } : {}, true)
    close()
  }
  function submit() {
    if (!input.success || twin || busy) return
    setBusy(true)
    setFailed(undefined)
    feed.own(() => create(input.data)).catch(feed.fail)
  }
  const dismiss = () => {
    if (!busy) close()
  }
  if (!data.directory?.canCreate) return null
  return (
    <Dialog
      title={t(managed.length ? 'orgNewFurther' : 'orgNewOwn')}
      close={dismiss}
      closeLabel={t('close')}
    >
      <form
        className="stack site-dialog"
        // The dialog puts the cursor where it finds this attribute.
        ref={(form) => {
          form?.querySelector('input')?.toggleAttribute('autofocus', true)
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <p>{t(managed.length ? 'orgNewFurtherHint' : 'orgNewOwnHint')}</p>
        {managed.length > 0 && (
          <Notice
            icon="info"
            title={t('orgNewPayer')}
            description={t('orgNewPayerHint')}
            action={
              <Button disabled={busy} onClick={addSite}>
                {t('addSite')}
              </Button>
            }
          />
        )}
        <Field
          label={t('orgSettingsName')}
          type="text"
          maxLength={120}
          value={name}
          change={(next) => {
            setName(next)
            setFailed(undefined)
          }}
          disabled={busy}
          autoComplete="off"
        />
        <DomainField
          t={t}
          label={t('orgCreateDomain')}
          value={text}
          disabled={busy}
          change={(next) => {
            setText(next)
            setFailed(undefined)
          }}
        >
          {twin && (
            <Notice
              tone="amber"
              icon="warning"
              title={t('orgNewTwin', { name: twin.organization })}
              description={t('orgNewTwinHint')}
            />
          )}
        </DomainField>
        {failed && (
          <Notice
            alert
            tone="red"
            title={t(errorLabel(failed.error))}
            description={t(failed.checked ? 'clNothing' : 'orgNewUnclear')}
          />
        )}
        <div className="actions end">
          <Button className="site-cancel" disabled={busy} onClick={dismiss}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : 'plus'}
            disabled={busy || !input.success || !!twin}
          >
            {t('orgNew')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
