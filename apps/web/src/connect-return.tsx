import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { Button } from '@crawlfoundry/ui'
import { addressBook, addressStore } from './address-book.ts'
import { connectCloudApi } from './connect-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import type { TopUpPage } from './top-up-data.ts'
import { toPath } from './paths.ts'

// The page of the link on an installation. Its origin always comes from the server.
const connectPage = (data: Dashboard) =>
  toPath('/betreiber', { s: 'connect' }, addressBook(data, addressStore.version())).href
export const installationUrl = (origin: string, data: Dashboard) => origin + connectPage(data)

const linkKey = (organizationId: string) => 'connect-return:' + organizationId
// What a purchase names when somebody came from an installation to top up.
export function connectStart({ data, view, search }: TopUpPage) {
  const connectId = search.connect ?? sessionStorage.getItem(linkKey(view.organization.organizationId))
  return connectId ? { connectId, returnPath: connectPage(data) } : undefined
}
// The server names the origin only while the link is valid.
export function useInstallation({ data, view }: TopUpPage, link: string | null | undefined) {
  const { session } = data.identity
  const { organizationId } = view.organization
  return useQuery({
    queryKey: ['connect-return', session, organizationId, link],
    queryFn: ({ signal }) => connectCloudApi(session).origin(organizationId, link!, signal),
    enabled: !!link,
    retry: false,
  })
}

// Whoever came from an installation to top up finds the way back, also after the page of the
// payment provider. That page returns to a fixed address, so this tab remembers the link.
export function useConnectReturn(page: OrganizationPage) {
  const { data, view, search, t } = page
  const key = linkKey(view.organization.organizationId)
  const asked = search.connect
  useEffect(() => {
    if (asked) sessionStorage.setItem(key, asked)
  }, [asked, key])
  const origin = useInstallation(page, asked ?? sessionStorage.getItem(key)).data?.origin
  if (!origin) return null
  return <Button href={installationUrl(origin, data)}>{t('cnAskBack')}</Button>
}
