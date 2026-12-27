import { Button } from '@crawlfoundry/ui'
import { ProviderRow, ServiceMark } from './agents-connections.tsx'
import { bingTrouble } from './bing-guide.tsx'
import { useConnect } from './connect-visit.ts'
import { displayDate, usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// One row of the website connections. The figures stand next to Google in the search view.
export function BingConnection() {
  const { t, client, locale, site } = usePage()
  const connect = useConnect()
  const { data } = useSiteQuery(
    ['bing'],
    (signal) => client.bing(signal),
    true,
    ({ connection }) => connection?.loading === true,
  )
  if (!data) return null
  const { connection } = data
  const trouble = bingTrouble(connection)
  const action = connection ? (trouble ? 'vbFix' : 'vbManage') : 'vbConnect'
  return (
    <ProviderRow
      mark={<ServiceMark icon="globe" />}
      name={t('biTitle')}
      by={
        trouble
          ? t(trouble, { name: 'Bing', domain: site.domain })
          : (connection?.address ?? t('biHint'))
      }
      state={t(trouble ? 'vbBroken' : connection ? 'gcLinked' : 'agNotConnected')}
      note={
        !trouble && connection?.fetchedAt
          ? t('biFetched', { date: displayDate(connection.fetchedAt, locale) })
          : undefined
      }
      tone={connection && !trouble ? 'good' : 'quiet'}
      action={
        site.canManage && (
          <Button
            aria-label={t(connection ? 'vbActionOf' : 'vbConnectOf', {
              action: t(action),
              name: t('biTitle'),
            })}
            onClick={() => connect('bing')}
          >
            {t(action)}
          </Button>
        )
      }
    />
  )
}
