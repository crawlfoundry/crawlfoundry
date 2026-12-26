import { PagePath } from '@crawlfoundry/contracts/fetch'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'

export * from '@crawlfoundry/contracts/behavior'
export type MapLayer = 'cell' | 'dead' | 'rage'
export function reachLabel(value: number, locale: string) {
  return value.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
}
// Display the same limited destinations accepted by the collector, as text.
export function visibleLink(value: string) {
  if (PagePath.safeParse(value).success) return true
  const url = URL.parse(value)
  return (
    !!url &&
    /^https?:$/.test(url.protocol) &&
    url.origin === value &&
    WebsiteDomain.safeParse(url.hostname).success
  )
}
