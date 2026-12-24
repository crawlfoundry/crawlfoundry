import { useState } from 'react'
import { canAdminister, OrganizationChange } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Notice, Select } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { SiteDialog } from './new-site.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { AssignmentPreview, PendingAssignmentJobs } from './customers-access.tsx'
import { assignmentPaused, customerLabels, type Customer, type Website } from './customers-data.ts'

type Edit =
  | { action: 'addCustomer' }
  | { action: 'renameCustomer'; customer: Customer }
  // A website for a chosen client, a client for a chosen website, or both open.
  | { action: 'assign'; website: Website; customer?: never; targetId?: string }
  | { action: 'assign'; customer?: Customer; website?: never }
type Opened = Edit | { action: 'addSite'; customer?: Customer }

export function useEditor(page: OrganizationPage, rows: Website[], saved: () => void) {
  const org = page.view.organization
  const stamp = [page.generation, org.organizationId, org.accessRevision, org.revision].join('/')
  const [picked, set] = useState<{ stamp: string; edit: Opened }>()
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
  const open = (edit: Opened) => set({ stamp, edit })
  const dismiss = () => set((current) => (current === picked ? undefined : current))
  function dialog() {
    if (!current) return null
    const { edit } = picked
    if (edit.action === 'addSite')
      return (
        <SiteDialog
          page={page}
          organizationId={org.organizationId}
          fixed
          {...(edit.customer ? { client: edit.customer.id } : {})}
          close={dismiss}
        />
      )
    return (
      <Editor
        page={page}
        rows={rows}
        edit={edit}
        close={(didSave) => {
          dismiss()
          if (didSave && page.feed.getSnapshot().generation === page.generation) saved()
        }}
      />
    )
  }
  return { active: current, allowed, open, dialog: dialog() }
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
  const assigning = edit.action === 'assign'
  const targetId = assigning && edit.website ? edit.targetId : undefined
  const [text, write] = useState(rename ? edit.customer.name : '')
  // Without a chosen client the list offers the websites that have none.
  const offered = rows.filter((row) =>
    assigning && edit.customer ? row.customer?.id !== edit.customer.id : !row.customer,
  )
  const [siteId, chooseSite] = useState<string>(
    assigning
      ? (edit.website?.site.workspaceId ??
          (offered.length === 1 ? (offered[0]?.site.workspaceId ?? '') : ''))
      : '',
  )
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
      : rename
        ? { action: edit.action, customerId: edit.customer.id, name: text }
        : { action: edit.action, name: text },
  )
  const valid =
    command.success &&
    !paused &&
    (!rename || text.trim() !== edit.customer.name) &&
    (!assigning || (changed && (!customerId || !!target)))
  const title = editorTitle()
  function editorTitle() {
    if (!assigning) return t(rename ? 'cuRenameTitle' : 'cuAdd')
    return t(edit.website?.customer ? 'cuChange' : edit.customer ? 'cuAssignSite' : 'cuAssign')
  }
  const cancel = () => {
    if (!busy) close(false)
  }
  function send() {
    if (!valid || !command.success || busy || !canAdminister(organization)) return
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
        close(true)
      })
      .catch(warn)
      .finally(() => working(false))
  }
  function editorActions() {
    return (
      <>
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
      </>
    )
  }

  function customerFields() {
    return (
      <>
        {!rename && <p>{t('cuNewHint', { name: organization.name })}</p>}
        <Field
          type="text"
          label={t('cuName')}
          value={text}
          change={(value) => {
            write(value)
            warn(undefined)
          }}
          maxLength={120}
          disabled={busy}
          autoComplete="off"
        />
        {text && !command.success && <p role="alert">{t('invalid')}</p>}
      </>
    )
  }

  function assignmentFields(assignment: Extract<Edit, { action: 'assign' }>) {
    return (
      <div className="cu-assignment stack">
        <div className="field">
          {t('site')}
          {assignment.website ? (
            <bdi>{assignment.website.site.domain}</bdi>
          ) : (
            <Select
              label={t('site')}
              value={siteId}
              disabled={busy}
              options={[
                { value: '', label: t('firstStep') },
                ...offered.map(({ site, customer }) => ({
                  value: site.workspaceId,
                  label: site.domain + (customer ? ' · ' + label(customer) : ''),
                })),
              ]}
              change={(value) => {
                chooseSite(value)
                warn(undefined)
              }}
            />
          )}
        </div>
        {selected?.customer && (
          <div className="field">
            {t('cuPrevious')}
            <bdi>{label(selected.customer)}</bdi>
          </div>
        )}
        <div className="field">
          {t(selected?.customer ? 'cuNext' : 'ssCustomer')}
          {assignment.customer || targetId !== undefined ? (
            <bdi>{target ? label(target) : t('cuUnassigned')}</bdi>
          ) : (
            <Select
              label={t(selected?.customer ? 'cuNext' : 'ssCustomer')}
              value={customerId}
              disabled={busy}
              options={[
                { value: '', label: selected?.customer ? t('cuUnassigned') : t('cuChooseClient') },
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
    )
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
        {assigning ? assignmentFields(edit) : customerFields()}
        {editorActions()}
      </form>
    </Dialog>
  )
}
