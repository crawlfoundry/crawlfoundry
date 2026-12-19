import { Button, Icon } from '@crawlfoundry/ui'
import type { ProfileFigure } from '@crawlfoundry/contracts/domain-profile'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { longDay } from './backlinks-state.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { useSiteQuery } from './feature-state.tsx'

// Own-domain figures of the domain profile (docs/domain-profile.md): the newest
// known market and link values, each with the day it was measured. Reads only
// stored observations, never buys.
function useLatest(group: 'keywords' | 'backlinks') {
  const { site } = usePage()
  const api = useProfileApi()
  const domain = site.domain.replace(/^www\./u, '')
  return useSiteQuery(
    ['domain-profile', 'latest', group, domain],
    async (signal) => {
      const result = await api.latest({ domain, group }, signal)
      if (result.workspaceId !== site.workspaceId || result.domain !== domain)
        throw new RequestError('proxy')
      return result.figures
    },
    site.modules?.includes(group) === true,
  )
}
export function useOwnProfile() {
  const words = useLatest('keywords')
  const links = useLatest('backlinks')
  return [...(words.data ?? []), ...(links.data ?? [])]
}

function pick(figures: ProfileFigure[], names: string[]) {
  for (const name of names) {
    const hits = figures.filter((f) => f.metric === name)
    const newest = hits.toSorted((a, b) => b.day.localeCompare(a.day))[0]
    if (newest) return newest
  }
  return undefined
}

export function ProfileTile() {
  const { t, locale, site, openSite } = usePage()
  const figures = useOwnProfile()
  const keywords = pick(figures, ['organic.keywords', 'ranked.total'])
  // Search figures of one market: the market of the newest keyword count.
  const market = keywords
    ? figures.filter((f) => f.market === keywords.market || f.market === 'global')
    : figures
  const traffic = pick(market, ['organic.traffic', 'ranked.traffic'])
  const domains = pick(market, ['links.domains'])
  const strength = pick(market, ['links.rank'])
  const shown = [keywords, traffic, domains, strength].filter((f) => f !== undefined)
  if (!shown.length) return null
  const day = (f: ProfileFigure) => longDay(f.day, locale)
  const value = (f: ProfileFigure | undefined) => (f ? Math.round(f.value).toLocaleString(locale) : '–')
  const rows = [
    [t('ovProfileTraffic'), traffic],
    [t('ovProfileDomains'), domains],
    [t('ovProfileStrength'), strength],
  ] as const
  const lead = keywords ?? shown[0]
  return (
    <section className="panel ov-tile" aria-label={t('ovProfile')}>
      <div className="ov-tile-heading">
        <h2>{t('ovProfile')}</h2>
        {lead && <span>{t('ovProfileAsOf', { date: day(lead) })}</span>}
      </div>
      <div className="ov-stat">
        <strong>{value(keywords)}</strong>
        <span>{t('ovProfileKeywords')}</span>
      </div>
      <ul>
        {rows.map(([label, figure]) => (
          <li key={label}>
            <span
              className="ov-caption"
              title={figure ? t('ovProfileAsOf', { date: day(figure) }) : label}
            >
              {label}
            </span>
            <span>{value(figure)}</span>
          </li>
        ))}
      </ul>
      <Button variant="link" className="ov-link" onClick={() => openSite(site, '/domain', {})}>
        {t('ovProfileOpen')}
        <Icon name="next" />
      </Button>
    </section>
  )
}
