import './new-site.css'
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Loading, Notice, Segments, Select } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { ClientPick, isChosen, type ClientChoice } from './client-pick.tsx'
import { ClosedHint } from './closure-card.tsx'
import { DomainField } from './domain-field.tsx'
import { bareDomain, foundDomain } from './domain-input.ts'
import { revealAddedSite } from './first-audit.tsx'
import { usePage, type Page } from './context.ts'
import { addWebsite, ClosedDomain, openAssignment, type SiteOutcome } from './new-site-steps.ts'
import { useSiteView } from './new-site-view.ts'
import { orgApi } from './organization-api.ts'
import { currentAddress } from './paths.ts'
import { screenModule } from './screen-module.tsx'
import type { TakeFrame, TakeProps } from './site-handover-take.tsx'

const TakeSite = screenModule<TakeProps>(() =>
  import('./site-handover-take.tsx').then((m) => m.TakeSite),
)

type SitePage = Pick<Page, 't' | 'data' | 'feed' | 'generation' | 'openSite' | 'archived'>
export const administered = ({ data }: Pick<Page, 'data'>) =>
  (data.directory?.organizations ?? []).filter((o) => canAdminister(o) && !o.archived)
// Only an owner may take over a website from another organization.
export const takers = (page: Pick<Page, 'data'>) => administered(page).filter((o) => o.role === 'owner')

// `quiet` while an empty state on the same page carries the first step.
export function NewSite({ quiet = false }: { quiet?: boolean }) {
  const page = usePage()
  const [open, setOpen] = useState(false)
  if (!administered(page).length) return null
  return (
    <>
      <Button icon="plus" variant={open || quiet ? 'plain' : 'primary'} onClick={() => setOpen(true)}>
        {page.t('addSite')}
      </Button>
      {open && (
        <SiteDialog
          page={page}
          organizationId={page.search.org ?? page.site.organizationId}
          close={() => setOpen(false)}
        />
      )}
    </>
  )
}

// The organization that pays for the website and its first runs.
export function Payer({
  t,
  org,
  options,
  disabled,
  change,
}: Pick<SitePage, 't'> & {
  org: Organization
  options: Organization[]
  disabled: boolean
  change: (organizationId: string) => void
}) {
  if (options.length < 2) return <p className="sub">{t('clPays', { name: org.name })}</p>
  return (
    <div className="field client-pick">
      {t('organization')}
      <Select
        label={t('organization')}
        value={org.organizationId}
        disabled={disabled}
        options={options.map((o) => ({ value: o.organizationId, label: o.name }))}
        change={change}
      />
      <span className="sub">{t('clOwner')}</span>
    </div>
  )
}

// The organization has this website already, active or in its archive.
function Known({
  page,
  org,
  domain,
  open,
  closed,
  close,
}: {
  page: SitePage
  org: Organization | undefined
  domain: string
  open: Page['site'] | undefined
  closed: boolean
  close: () => void
}) {
  const { t } = page
  if (closed && !open) return <ClosedHint name={domain} place="archive" org={org} close={close} />
  return (
    <Notice
      tone="teal"
      icon="check"
      title={t('alreadySite')}
      description={t('siteIn', { domain, organization: org?.name ?? '' })}
      action={
        open && (
          <Button variant="primary" onClick={() => page.openSite(open, '/audit')}>
            {t('siteOpen')}
          </Button>
        )
      }
    />
  )
}

type SiteProps = {
  page: SitePage
  organizationId?: string | undefined
  fixed?: boolean
  client?: string
  // The code of a handover from an opened link. Empty when the link carries no valid one.
  code?: string
  // A domain from another page of the product, for example a check.
  domain?: string
  // Runs once the website exists, before it opens. Its failure never undoes the website.
  added?: (workspaceId: WorkspaceId) => Promise<void>
  result?: { title: string; content: ReactNode; close: () => void } | undefined
  close: () => void
}

// A website is new, or another organization hands it over with a code. `fixed` keeps the
// organization of the page, `client` the client whose page opened the dialog.
export function SiteDialog(props: SiteProps) {
  const { page, organizationId, fixed = false, client, code, domain, added, close } = props
  const { t } = page
  const [way, turn] = useState<'new' | 'take'>(code === undefined ? 'new' : 'take')
  const [busy, setBusy] = useState(false)
  const [frame, setFrame] = useState<TakeFrame>()
  const owners = takers(page).filter((o) => !fixed || o.organizationId === organizationId)
  const choice = owners.length > 0 && !domain && !added && (
    <Segments
      label={t('addSite')}
      value={way}
      options={[
        { value: 'new', label: t('hoNew') },
        { value: 'take', label: t('hoTake') },
      ]}
      change={(next) => {
        if (busy) return
        setFrame(undefined)
        turn(next)
      }}
    />
  )
  const taking = way === 'take'
  const working = taking ? frame?.busy : busy
  if (props.result)
    return (
      <Dialog title={props.result.title} closeLabel={t('close')} close={props.result.close} settled>
        {props.result.content}
      </Dialog>
    )
  return (
    <Dialog
      title={(taking && frame?.title) || t('addSite')}
      close={() => {
        if (!working) close()
      }}
      closeLabel={t('close')}
      settled={!!taking && !!frame?.settled}
    >
      <div className="stack site-ways">
        {!(taking && frame?.title) && choice}
        {taking ? (
          <Suspense fallback={<Loading label={t('loading')} />}>
            <TakeSite
              t={t}
              owners={owners}
              organizationId={organizationId}
              client={client}
              code={code}
              frame={setFrame}
              close={close}
            />
          </Suspense>
        ) : (
          <NewSiteForm {...props} busy={busy} setBusy={setBusy} />
        )}
      </div>
    </Dialog>
  )
}

// One field first. The rest appears once the address names a website. Whoever
// works with clients sees that field at once.
function NewSiteForm({
  page,
  organizationId,
  fixed = false,
  client,
  domain: known,
  added,
  close,
  busy,
  setBusy,
}: SiteProps & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const { t, data, feed } = page
  const { session } = data.identity
  const [text, setText] = useState(() => known ?? '')
  const [choice, choose] = useState(organizationId)
  const [picked, pick] = useState<ClientChoice | undefined>(client)
  const [failed, setFailed] = useState<Extract<SiteOutcome, { error: unknown }>>()
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])
  const all = administered(page)
  const org = all.find((o) => o.organizationId === choice) ?? all[0]
  const query = useSiteView(org)
  const view = failed?.view ?? query.data
  const clients = view?.customers ?? []
  const domain = foundDomain(text)
  // With and without www is the same website.
  const same = (s: { domain: string }) => !!domain && bareDomain(s.domain) === bareDomain(domain)
  const own = (s: { organizationId: string }) => s.organizationId === org?.organizationId
  const visible = data.sites.find((s) => own(s) && !s.archived && same(s))
  // Adding it again would start empty. Restoring it brings all data back.
  const archived = page.archived.find((s) => own(s) && same(s))
  const twin = busy ? undefined : (visible ?? archived ?? view?.sites.find(same))
  // Without a client the website is the organization's own.
  const chosen = picked ?? (clients.length ? undefined : '')
  const ready = !!domain && !twin && !!view && isChosen(chosen)
  const dismiss = () => {
    if (!busy) close()
  }
  async function add(site: string, target: ClientChoice) {
    if (!org) return
    const previous = currentAddress()
    const outcome = await feed.own(() =>
      addWebsite(
        {
          view: () => orgApi(session, org).view(new AbortController().signal),
          change: ({ organization }, command) => orgApi(session, organization).change(command),
        },
        { domain: site, client: target },
      ),
    )
    if (!outcome.site) {
      // The client exists already, so the next attempt chooses it by its id.
      if (outcome.client) pick(outcome.client.id)
      setFailed(outcome)
      return
    }
    const { workspaceId, domain: created } = outcome.site
    await added?.(workspaceId).catch(() => undefined)
    // The website stays. Its settings open and offer the client again.
    if (outcome.missing) openAssignment.set(workspaceId, outcome.missing.id)
    revealAddedSite(
      page,
      { organizationId: org.organizationId, workspaceId, domain: created },
      previous,
      !!outcome.missing,
    )
    close()
  }
  function submit() {
    if (!domain || !ready || !isChosen(chosen) || busy) return
    setBusy(true)
    setFailed(undefined)
    add(domain, chosen)
      .catch((error: unknown) => setFailed({ error }))
      .finally(() => {
        if (shown.current) setBusy(false)
      })
  }
  const change = (next: ClientChoice | undefined) => {
    pick(next)
    setFailed(undefined)
  }
  function problem() {
    if (!failed) return null
    if (failed.error instanceof ClosedDomain)
      return <ClosedHint name={domain ?? ''} place="trash" org={org} close={close} />
    const { error, client: made } = failed
    return (
      <Notice
        alert
        tone="red"
        title={t(errorLabel(error))}
        description={
          made ? t('clOnlyClient', { name: made.name }) : t(failed.view ? 'clNothing' : 'clUnclear')
        }
      />
    )
  }
  return (
    <form
      className="stack site-dialog"
      // The dialog puts the cursor where it finds this attribute.
      ref={(form) => {
        form?.querySelector('input')?.toggleAttribute('autofocus', true)
      }}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <DomainField
        t={t}
        value={text}
        disabled={busy}
        change={(next) => {
          setText(next)
          setFailed(undefined)
        }}
      >
        {twin && (
          <Known
            page={page}
            org={org}
            domain={twin.domain}
            open={visible}
            closed={!!archived}
            close={close}
          />
        )}
      </DomainField>
      {!twin && (clients.length > 0 || (typeof picked === 'object' && !!domain)) && (
        <ClientPick t={t} clients={clients} value={picked} change={change} disabled={busy} />
      )}
      {domain && !twin && view && !clients.length && typeof picked !== 'object' && (
        <Button
          variant="link"
          className="client-ask"
          disabled={busy}
          onClick={() => change({ name: '' })}
        >
          {t('clFor')}
        </Button>
      )}
      {domain && !twin && org && (
        <Payer
          t={t}
          org={org}
          options={fixed ? [org] : all}
          disabled={busy}
          change={(next) => {
            choose(next)
            change(undefined)
          }}
        />
      )}
      {problem()}
      {query.isError && !view && <Notice alert tone="red" title={t(errorLabel(query.error))} />}
      {!twin && (
        <div className="actions end">
          <Button className="site-cancel" disabled={busy} onClick={dismiss}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : 'plus'}
            disabled={busy || !ready}
          >
            {t('addSite')}
          </Button>
        </div>
      )}
    </form>
  )
}
