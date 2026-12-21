import { useState } from 'react'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { Button, Dialog, Field, Notice, Select } from '@crawlfoundry/ui'
import { errorLabel, RequestError, workspaceApi } from './api.ts'
import { DomainHint, revealAddedSite } from './first-audit.tsx'
import { groups, usePage } from './context.ts'
import { useSiteOptions } from './site-options.ts'
import { currentAddress } from './paths.ts'

// `quiet` while an empty state on the same page carries the first step.
export function NewSite({ quiet = false }: { quiet?: boolean }) {
  const page = usePage()
  const { site, data, t, path } = page
  const preferences = useSiteOptions()
  const [open, setOpen] = useState(false)
  const [domain, setDomain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [choice, choose] = useState<string>(site.organizationId)

  const options = groups(data.sites).filter(
    (g) =>
      (path !== '/organisation' || g.org === site.organizationId) &&
      (data.view
        ? g.sites.some((s) => s.canAddSite)
        : g.org === site.organizationId && preferences.data?.owner),
  )
  if (!options.length) return null
  const org = options.find((g) => g.org === choice) ?? options[0]
  const target = data.view ? org?.sites.find((s) => s.canAddSite) : org?.sites[0]
  const normalized = WebsiteDomain.safeParse(domain)
  const existing = org?.sites.find((s) => s.domain === normalized.data)
  const close = () => {
    if (!busy) setOpen(false)
  }
  const submit = () => {
    if (!normalized.success || !target || busy || existing) return
    setBusy(true)
    setError(undefined)
    const previousHash = currentAddress()
    const { session } = data.identity
    workspaceApi(session, target)
      .register({ organizationId: target.organizationId, domain: normalized.data, confirmed: true })
      .then(({ workspaceId, organizationId, domain: saved }) => {
        if (organizationId !== target.organizationId || saved !== normalized.data)
          throw new RequestError('proxy')
        revealAddedSite(page, { organizationId, workspaceId, domain: saved }, previousHash)
      })
      .catch(setError)
      .finally(() => setBusy(false))
  }
  return (
    <>
      <Button
        icon="plus"
        variant={open || quiet ? 'plain' : 'primary'}
        onClick={() => {
          choose(site.organizationId)
          setError(undefined)
          setDomain('')
          setOpen(true)
        }}
      >
        {t('addSite')}
      </Button>
      {open && (
        <Dialog title={t('addSite')} close={close} closeLabel={t('close')}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            <p>{t('addInfo')}</p>
            <div className="field">
              {t('organization')}
              <Select
                label={t('organization')}
                value={org?.org ?? choice}
                disabled={busy}
                options={options.map((o) => ({ value: o.org, label: o.name }))}
                change={(next) => {
                  if (!busy) {
                    choose(next)
                    setError(undefined)
                  }
                }}
              />
            </div>
            <div className="stack compact">
              <Field
                label={t('siteDomain')}
                type="text"
                name="domain"
                value={domain}
                disabled={busy}
                change={(next) => {
                  setDomain(next)
                  setError(undefined)
                }}
                autoComplete="off"
                maxLength={253}
              />
              <DomainHint
                page={page}
                value={domain}
                domain={normalized.data}
                exists={!!existing}
                existing={existing}
              />
            </div>
            {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
            <div className="actions end">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                icon={busy ? 'loading' : 'plus'}
                disabled={busy || !target || !normalized.success || !!existing}
              >
                {t('addSite')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}
