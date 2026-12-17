import type { Market } from '@crawlfoundry/contracts/keywords'

// The market a keyword view opens in. The database and other tools carry it in
// their address so a link keeps market, language and device.
export type Region = Pick<Market, 'market' | 'language' | 'device'>
export const regionParams = ({ market, language, device }: Region) => ({
  kwMarket: market,
  kwLanguage: language,
  kwDevice: device,
})
