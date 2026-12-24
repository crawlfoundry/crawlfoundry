import { useQuery } from '@tanstack/react-query'
import type { AccountSession } from '@crawlfoundry/contracts/account'
import { Button, Loading } from '@crawlfoundry/ui'
import { api } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Translate } from './messages.ts'

const browsers = {
  chrome: 'Chrome',
  edge: 'Edge',
  firefox: 'Firefox',
  opera: 'Opera',
  safari: 'Safari',
  samsung: 'Samsung Internet',
} as const
const systems = {
  android: 'Android',
  chromeos: 'ChromeOS',
  ios: 'iOS',
  linux: 'Linux',
  macos: 'macOS',
  windows: 'Windows',
} as const

function deviceName({ browser, system }: AccountSession['device'], t: Translate) {
  if (browser && system) return t('acDevice', { browser: browsers[browser], system: systems[system] })
  return browser ? browsers[browser] : system ? systems[system] : t('acDeviceUnknown')
}

export const sessionsKey = (session: string, generation: number) => [
  'account-sessions',
  generation,
  session,
]

// Every place the person is signed in, the current one first. The current one
// ends by signing out.
export function SessionList({
  busy,
  pending,
  end,
}: {
  busy: boolean
  // The session that is being ended.
  pending: string | undefined
  end: (id: string) => void
}) {
  const { t, locale, data, generation } = useSessionPage()
  const { session } = data.identity
  const query = useQuery({
    queryKey: sessionsKey(session, generation),
    queryFn: ({ signal }) => api.sessions(session, signal),
    retry: false,
    gcTime: 0,
  })
  if (query.isError) return <LoadProblem query={query} />
  if (!query.data) return <Loading label={t('loading')} />
  return (
    <ul className="account-sessions">
      {query.data.sessions.map(({ id, current, device, createdAt, usedAt, expiresAt }) => {
        const name = deviceName(device, t)
        const since = displayDate(createdAt, locale)
        return (
          <li key={id} className="setting-item">
            <div>
              <strong>{name}</strong>
              <div className="sub">
                {current
                  ? t('acHere', { until: displayDate(expiresAt, locale) })
                  : t('acUsed', { time: displayDate(usedAt, locale), since })}
              </div>
            </div>
            {!current && (
              <Button
                icon={pending === id ? 'loading' : undefined}
                disabled={busy}
                aria-label={t('acEndFor', { name, since })}
                onClick={() => end(id)}
              >
                {t('acEnd')}
              </Button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
