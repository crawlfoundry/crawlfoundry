import type { Market } from '@crawlfoundry/contracts/keywords'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { regionParams } from './keyword-region.ts'
import { MarketPicker } from './market-picker.tsx'
import { MarketSeriesPanel } from './market-series.tsx'

// Saved snapshots of the domain and its link stands, one at a time: fetch a
// window, import a file, plan regular fetches or open the links in Backlinks.
// The profile above always reads the newest stand of each module.
export function Sources({ domain, market }: { domain: string; market: Market }) {
  const { t, site, search, openSite } = usePage()
  const links = !!site.modules?.includes('backlinks')
  return (
    <section className="dv-sources" aria-label={t('dvSources')}>
      <h2 className="dv-stands-title">{t('dvSources')}</h2>
      <MarketPicker kind="domainSnapshot" domain={domain} market={market}>
        {() => null}
      </MarketPicker>
      {links && (
        <MarketPicker kind="marketLinks" domain={domain} market={market}>
          {() => null}
        </MarketPicker>
      )}
      <div className="feature-row">
        <MarketSeriesPanel domain={domain} market={market} />
        {links && (
          <Button
            icon="link"
            onClick={() =>
              openSite(site, '/backlinks', {
                ...regionParams(market),
                kwLocation: market.location ?? undefined,
                zeit: search.zeit ?? '30',
                marketDoc: search.marketDoc,
                linkDoc: search.linkDoc,
                term: domain,
                ansicht: 'links',
              })
            }
          >
            {t('blOpen')}
          </Button>
        )}
      </div>
    </section>
  )
}
