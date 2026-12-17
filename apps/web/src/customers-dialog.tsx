import { useState } from 'react'
import { canAdminister, OrganizationChange } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Notice, Select } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { DomainHint, revealAddedSite } from './first-audit.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { AssignmentPreview, PendingAssignmentJobs } from './customers-access.tsx'
import { assignmentPaused, customerLabels, type Customer, type Website } from './customers-data.ts'
import { currentAddress } from './paths.ts'

type Edit =
  | { action: 'addCustomer' | 'addSite' }
  | { action: 'renameCustomer'; customer: Customer }
  | { action: 'assign'; website: Website; customer?: never; targetId?: string }
  | { action: 'assign'; customer: Customer; website?: never }

export function useEditor(page: OrganizationPage, rows: Website[], saved: () => void) {
  const org = page.view.organization
  const stamp = [page.generation, org.organizationId, org.accessRevision, org.revision].join('/')
  const [picked, set] = useState<{ stamp: string; edit: Edit }>()
  const allowed = canAdminister(org)
  const site = picked?.edit.action === 'assign' ? picked.edit.website?.site : null
  const current =
    allowed &&
    picked?.stamp === stamp &&
    (!site ||
      rows.some(
        (row) =>
          row.site.workspaceId === site.workspaceId && row.site.accessRevision === site.accessRevision,
      ))
  const open = (edit: Edit) => set({ stamp, edit })
  return {
    active: current,
    allowed,
    open,
    dialog: current && (
      <Editor
        page={page}
        rows={rows}
        edit={picked.edit}
        close={(didSave) => {
          set((current) => (current === picked ? undefined : current))
          if (didSave && page.feed.getSnapshot().generation === page.generation) saved()
        }}
      />
    ),
  }
}

function Editor({
  page,
  edit,
  rows,
  close,
}: {
  page: OrganizationPage
  edit: Edit
  rows: Website[]
  close: (saved: boolean) => void
}) {
  const { t, view } = page
  const { customers, organization } = view
  const label = customerLabels(customers)
  const rename = edit.action === 'renameCustomer'
  const addingSite = edit.action === 'addSite'
  const assigning = edit.action === 'assign'
  const targetId = assigning && edit.website ? edit.targetId : undefined
  const [text, write] = useState(rename ? edit.customer.name : '')
  const [siteId, chooseSite] = useState<string>(assigning ? (edit.website?.site.workspaceId ?? '') : '')
  const [customerId, chooseCustomer] = useState(
    assigning ? (targetId ?? edit.customer?.id ?? edit.website?.customer?.id ?? '') : '',
  )
  const [busy, working] = useState(false)
  const [error, warn] = useState<unknown>()
  const target = customers.find((c) => c.id === customerId)
  const selected = rows.find((row) => row.site.workspaceId === siteId)
  const changed = !!selected && (selected.customer?.id ?? '') !== customerId
  const paused = changed && assignmentPaused(selected.site)
  const command = OrganizationChange.safeParse(
    assigning
      ? { action: edit.action, workspaceId: selected?.site.workspaceId, customerId: customerId || null }
      : addingSite
        ? { action: edit.action, domain: text, confirmed: true }
        : rename
          ? { action: edit.action, customerId: edit.customer.id, name: text }
          : { action: edit.action, name: text },
  )
  const domain = command.data?.action === 'addSite' ? command.data.domain : null
  const exists = !!domain && view.sites.some((item) => item.domain === domain)
  const existing = exists ? rows.find((row) => row.site.domain === domain)?.site : undefined
  const valid =
    command.success &&
    !paused &&
    !exists &&
    (!rename || text.trim() !== edit.customer.name) &&
    (!assigning || (changed && (!customerId || !!target)))
  const title = t(
    addingSite
      ? 'addSite'
      : rename
        ? 'cuRenameTitle'
        : !assigning
          ? 'cuAdd'
          : edit.website?.customer
            ? 'cuChange'
            : 'cuAssign',
  )
  const cancel = () => {
    if (!busy) close(false)
  }
  function send() {
    if (!valid || !command.success || busy || !canAdminister(organization)) return
    const previousHash = currentAddress()
    working(true)
    warn(undefined)
    page
      .change(command.data)
      .then((result) => {
        if (
          result.organizationId !== organization.organizationId ||
          (command.data.action === 'assign' && result.workspaceId !== command.data.workspaceId)
        )
          throw new RequestError('proxy')
        if (command.data.action === 'addSite') {
          if (!result.workspaceId) throw new RequestError('proxy')
          revealAddedSite(
            page,
            {
              workspaceId: result.workspaceId,
              organizationId: result.organizationId,
              domain: command.data.domain,
            },
            previousHash,
          )
          return
        }
        close(true)
      })
      .catch(warn)
      .finally(() => working(false))
  }
  return (
    <Dialog title={title} close={cancel} closeLabel={t('close')}>
      <form
        className="stack cu-dialog"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        {assigning ? (
          <div className="cu-assignment stack">
            <div className="field">
              {t('site')}
              {edit.website ? (
                <bdi>{edit.website.site.domain}</bdi>
              ) : (
                <Select
                  label={t('site')}
                  value={siteId}
                  disabled={busy}
                  options={[
                    { value: '', label: t('firstStep') },
                    ...rows
                      .filter((row) => row.customer?.id !== customerId)
                      .map(({ site, customer }) => ({
                        value: site.workspaceId,
                        label: site.domain + ' · ' + (customer ? label(customer) : t('cuUnassigned')),
                      })),
                  ]}
                  change={(value) => {
                    chooseSite(value)
                    warn(undefined)
                  }}
                />
              )}
            </div>
            {selected && (
              <div className="field">
                {t('cuPrevious')}
                <bdi>{selected.customer ? label(selected.customer) : t('cuUnassigned')}</bdi>
              </div>
            )}
            <div className="field">
              {t('cuNext')}
              {edit.customer || targetId !== undefined ? (
                <bdi>{target ? label(target) : t('cuUnassigned')}</bdi>
              ) : (
                <Select
                  label={t('cuNext')}
                  value={customerId}
                  disabled={busy}
                  options={[
                    { value: '', label: t('cuUnassigned') },
                    ...customers.map((c) => ({ value: c.id, label: label(c) })),
                  ]}
                  change={(value) => {
                    chooseCustomer(value)
                    warn(undefined)
                  }}
                />
              )}
            </div>
            {changed ? (
              <Notice
                tone="amber"
                icon="warning"
                title={t('cuWarning')}
                description={
                  <div className="stack compact">
                    <span>{t('cuSameOrg', { name: organization.name })}</span>
                    <span>{t('cuRevokeAccess')}</span>
                    {selected.site.receivedAudits && <strong>{t('stReceiptChange')}</strong>}
                    <details>
                      <summary>{t('cuConsequences')}</summary>
                      <p>{t('cuBindings')}</p>
                      <p>{t('cuDocuments')}</p>
                    </details>
                    {targetId !== undefined && <span>{t('cuReload')}</span>}
                  </div>
                }
              />
            ) : selected && selected.customer ? (
              <p className="sub">{t('cuNoChange')}</p>
            ) : null}
            {paused && <PendingAssignmentJobs page={page} site={selected.site} />}
            {changed && !paused && (
              <AssignmentPreview
                key={siteId + customerId}
                page={page}
                selected={selected}
                next={customerId || null}
              />
            )}
          </div>
        ) : (
          <>
            {!rename && <p>{addingSite ? t('addInfo') : t('cuNewHint', { name: organization.name })}</p>}
            {addingSite && (
              <span className="sub">
                {t('organization')} · {organization.name}
              </span>
            )}
            <Field
              type="text"
              label={t(addingSite ? 'siteDomain' : 'cuName')}
              value={text}
              change={(value) => {
                write(value)
                warn(undefined)
              }}
              maxLength={addingSite ? 253 : 120}
              disabled={busy}
              autoComplete="off"
            />
            {addingSite && (
              <DomainHint page={page} value={text} domain={domain} exists={exists} existing={existing} />
            )}
            {!addingSite && text && !command.success && <p role="alert">{t('invalid')}</p>}
          </>
        )}
        {error !== undefined && (
          <Notice
            tone="red"
            alert
            title={t(
              error instanceof RequestError && error.code === 'conflict'
                ? assigning
                  ? 'cuAssignmentConflict'
                  : 'cuConflict'
                : errorLabel(error),
            )}
          />
        )}
        <div className="actions end">
          <Button onClick={cancel} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : 'check'}
            disabled={busy || !valid}
          >
            {rename ? t('save') : assigning && changed && !customerId ? t('cuRemove') : title}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
