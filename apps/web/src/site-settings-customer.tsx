import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { canAdminister, type Organization, type OrgView } from '@crawlfoundry/contracts/organization'
import { Button, Select } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { AssignmentReview } from './customers-access.tsx'
import { assignmentPaused, customerLabels, websites } from './customers-data.ts'
import { useEditor } from './customers-dialog.tsx'
import { LoadProblem, useCommand } from './evidence.tsx'
import { openAssignment } from './new-site-steps.ts'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { DetailRow, OpenRow, Pencil, useRow } from './site-settings-rows.tsx'

function Assignment({ view }: { view: OrgView }) {
  const context = usePage()
  const { t, site, feed, data } = context
  const { organization, customers } = view
  const rows = websites(view, [site])
  const website = rows[0]
  const page: OrganizationPage = {
    ...context,
    view,
    change: (command) => feed.own(() => orgApi(data.identity.session, organization).change(command)),
  }
  const editor = useEditor(page, rows, feed.refresh)
  const row = useRow()
  const command = useCommand()
  const current = website?.customer?.id ?? ''
  // The website was added, assigning it did not work (new-site-steps.ts).
  const [missing, forget] = useState(() =>
    website?.customer
      ? undefined
      : customers.find((c) => c.id === openAssignment.read(site.workspaceId)),
  )
  const [draft, write] = useState(missing?.id ?? current)
  const label = t('ssCustomer')
  if (!website) return null
  const names = customerLabels(customers)
  if (!row.open && !missing)
    return (
      <>
        <DetailRow
          back={row.back}
          label={label}
          tip={t('ssCustomerHelp')}
          value={website.customer ? names(website.customer) : t('ssCustomerNone')}
          hint={customers.length ? undefined : t('cuNoCustomers')}
          action={
            customers.length ? (
              <Pencil
                label={label}
                begin={() => {
                  write(current)
                  row.begin()
                }}
              />
            ) : (
              <Button icon="plus" onClick={() => editor.open({ action: 'addCustomer' })}>
                {t('cuAdd')}
              </Button>
            )
          }
        />
        {editor.dialog}
      </>
    )
  const changed = draft !== current
  const close = () => {
    openAssignment.clear(site.workspaceId)
    forget(undefined)
    row.close()
  }
  return (
    <OpenRow
      label={label}
      tip={t('ssCustomerHelp')}
      busy={command.busy}
      blocked={!changed || assignmentPaused(site)}
      error={command.error}
      save={() =>
        command.run(
          async () => {
            const result = await page.change({
              action: 'assign',
              workspaceId: site.workspaceId,
              customerId: draft || null,
            })
            if (
              result.organizationId !== organization.organizationId ||
              result.workspaceId !== site.workspaceId
            )
              throw new RequestError('proxy')
          },
          () => {
            close()
            row.saved(t('ssSaved'))
          },
        )
      }
      close={close}
      reload={() => {
        command.dismiss()
        close()
        feed.refresh()
      }}
    >
      {missing && <p role="status">{t('clOpen', { name: missing.name })}</p>}
      <Select
        label={label}
        value={draft}
        options={[
          { value: '', label: t('ssCustomerNone') },
          ...customers.map((c) => ({ value: c.id, label: names(c) })),
        ]}
        change={(value) => {
          write(value)
          command.dismiss()
        }}
      />
      {changed && <AssignmentReview page={page} selected={website} next={draft || null} />}
    </OpenRow>
  )
}

export function ClientRow({ org }: { org: Organization }) {
  const { t, data, generation, site } = usePage()
  const query = useQuery({
    queryKey: [
      'site-customer',
      generation,
      site.workspaceId,
      site.accessRevision,
      org.organizationId,
      org.accessRevision,
      org.revision,
    ],
    queryFn: async ({ signal }) => {
      const view = await orgApi(data.identity.session, org).view(signal)
      if (
        view.organization.organizationId !== site.organizationId ||
        view.organization.accessRevision !== org.accessRevision ||
        view.organization.revision < org.revision ||
        !canAdminister(view.organization)
      )
        throw new RequestError('proxy')
      return view
    },
    // Another change of the organization renews the list, the open line stays.
    placeholderData: (before) =>
      before?.organization.organizationId === org.organizationId ? before : undefined,
    retry: false,
    gcTime: 0,
  })
  if (query.data) return <Assignment view={query.data} />
  return (
    <DetailRow
      label={t('ssCustomer')}
      value={
        query.isError ? (
          <LoadProblem
            error={query.error}
            retry={() => {
              query.refetch().catch(() => undefined)
            }}
          />
        ) : (
          <span className="sub">{t('loading')}</span>
        )
      }
    />
  )
}
