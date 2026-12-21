import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Search } from './context.ts'
import { ranges, rangeDays } from './period-range.ts'

// The market a keyword view opens in. The database and other tools carry it in
// their address so a link keeps market, language and device.
export type Region = Pick<Market, 'market' | 'language' | 'device'>
export const regionParams = ({ market, language, device }: Region) => ({
  kwMarket: market,
  kwLanguage: language,
  kwDevice: device,
})

// Rankings read device and range directly. Keep the region and period for onward links.
export function rankingTarget(market: Market, zeit: Search['zeit'] = '90'): Search {
  return {
    ...regionParams(market),
    kwLocation: market.location ?? undefined,
    zeit,
    device: market.device === 'mobile' ? 'mobile' : undefined,
    range: ranges.find((step) => String(rangeDays[step]) === zeit),
  }
}

export function importedTarget(market: Market & { tracked: boolean }, zeit: Search['zeit']): Search {
  return market.tracked
    ? { ...rankingTarget(market, zeit), ansicht: 'keywords' }
    : { ...regionParams(market), kwLocation: market.location ?? undefined, zeit: zeit ?? '30' }
}
