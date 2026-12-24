import { useQuery } from '@tanstack/react-query'
import { canAdminister, type Organization, type OrgView } from '@crawlfoundry/contracts/organization'
import { Button, Notice } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { customerLabels, websites } from './customers-data.ts'
import { useEditor } from './customers-dialog.tsx'
import { ResultPanel } from './feature-state.tsx'
import { openAssignment } from './new-site-steps.ts'
import { orgApi } from './organization-api.ts'
import { SettingRow, SettingsSection } from './site-settings-form.tsx'

function Assignment({ view }: { view: OrgView }) {
  const page = usePage()
  const { t, site, feed, data } = page
  const { organization, customers } = view
  const rows = websites(view, [site])
  const website = rows[0]
  const editor = useEditor(
    {
      ...page,
      view,
      async change(command) {
        try {
          const result = await orgApi(data.identity.session, organization).change(command)
          openAssignment.clear(site.workspaceId)
          return result
        } catch (error) {
          if (feed.getSnapshot().generation === page.generation) {
            if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
            else feed.refresh()
          }
          throw error
        }
      },
    },
    rows,
    feed.refresh,
  )
  if (!editor.allowed || !website) return <Notice title={t('notAvailable')} />
  const { customer } = website
  // The website was added, assigning it did not work (new-site-steps.ts).
  const missing = customer
    ? undefined
    : customers.find((c) => c.id === openAssignment.read(site.workspaceId))
  return (
    <>
      {missing && (
        <Notice
          tone="amber"
          icon="warning"
          title={t('clOpen', { name: missing.name })}
          description={t('clOpenHint')}
          action={
            <Button
              variant="primary"
              onClick={() => editor.open({ action: 'assign', website, targetId: missing.id })}
            >
              {t('cuAssign')}
            </Button>
          }
        />
      )}
      <SettingsSection title={t('ssCustomer')} subtitle={t('ssCustomerHelp')}>
        <SettingRow
          label={t('ssCustomer')}
          value={customer ? customerLabels(customers)(customer) : t('ssCustomerNone')}
          hint={customers.length ? undefined : t('cuNoCustomers')}
          action={
            customers.length ? (
              <Button icon="edit" onClick={() => editor.open({ action: 'assign', website })}>
                {t(customer ? 'cuChange' : 'cuAssign')}
              </Button>
            ) : (
              <Button icon="plus" onClick={() => editor.open({ action: 'addCustomer' })}>
                {t('cuAdd')}
              </Button>
            )
          }
        />
      </SettingsSection>
      {editor.dialog}
    </>
  )
}

export function CustomerSettings({ org }: { org: Organization }) {
  const { data, generation, site } = usePage()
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
    retry: false,
    gcTime: 0,
  })
  return (
    <ResultPanel query={query}>
      {(view) => <Assignment view={view} key={view.organization.revision} />}
    </ResultPanel>
  )
}
