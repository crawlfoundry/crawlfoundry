import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { Button } from '@crawlfoundry/ui'
import { addressBook, addressStore } from './address-book.ts'
import { connectCloudApi } from './connect-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { toPath } from './paths.ts'

// The page of the link on an installation. Its origin always comes from the server.
export const installationUrl = (origin: string, data: Dashboard) =>
  origin + toPath('/betreiber', { s: 'connect' }, addressBook(data, addressStore.version())).href

// Whoever came from an installation to top up finds the way back, also after the page of the
// payment provider. That page returns to a fixed address, so this tab remembers the link.
export function useConnectReturn({ data, view, search, t }: OrganizationPage) {
  const { session } = data.identity
  const { organizationId } = view.organization
  const key = 'connect-return:' + organizationId
  const asked = search.connect
  useEffect(() => {
    if (asked) sessionStorage.setItem(key, asked)
  }, [asked, key])
  const link = asked ?? sessionStorage.getItem(key)
  const query = useQuery({
    queryKey: ['connect-return', session, organizationId, link],
    queryFn: ({ signal }) => connectCloudApi(session).origin(organizationId, link!, signal),
    enabled: !!link,
    retry: false,
  })
  const origin = query.data?.origin
  if (!origin) return null
  return <Button href={installationUrl(origin, data)}>{t('cnAskBack')}</Button>
}
