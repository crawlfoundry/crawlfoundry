import type { MarketFilters, MarketPlan } from '@crawlfoundry/contracts/market-library'
import { marketDomain, marketNames } from '@crawlfoundry/contracts/market-domain'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import type { TargetLinkReportType, TargetReportType } from '@crawlfoundry/contracts/target-report'

type Condition = [string, '=' | '<=' | 'like' | 'in', string | number | string[]]
const joined = <T>(word: 'and' | 'or', parts: T[]) =>
  parts.flatMap((part, i) => (i ? [word, part] : [part]))

const hit = 'ranked_serp_element.serp_item.'
// Wildcards inside a path are sent as they are. That can only bring too many rows, and
// every row is checked again. Escaping them is not described and could bring none.
function paths({ scope, path }: MarketTarget) {
  if (scope === 'folder') return { exact: [path], like: [path + '/%', path + '?%'] }
  if (path === '/') return { exact: ['/', ''], like: ['/?%'] }
  return { exact: [path, path + '/'], like: [path + '?%', path + '/?%'] }
}
function keywordFilters(hosts: string[], target: MarketTarget): MarketFilters {
  const fixed: Condition[] = [
    [hit + 'rank_group', '<=', 100],
    [hit + 'domain', 'in', hosts],
  ]
  if (target.scope === 'host') return joined('and', fixed)
  const field = hit + 'relative_url'
  const { exact, like } = paths(target)
  const [only] = exact
  const group: Condition[] = [
    exact.length === 1 && only !== undefined ? [field, '=', only] : [field, 'in', exact],
    ...like.map((text): Condition => [field, 'like', text]),
  ]
  return joined<MarketFilters[number]>('and', [...fixed, joined('or', group)])
}
// Whole addresses, whatever their protocol.
function addressFilters(field: string, hosts: string[], target: MarketTarget): MarketFilters {
  const ends =
    target.scope === 'host'
      ? ['/%']
      : target.scope === 'folder'
        ? [target.path, target.path + '/%', target.path + '?%']
        : target.path === '/'
          ? ['', '/', '?%', '/?%']
          : [target.path, target.path + '/', target.path + '?%', target.path + '/?%']
  return joined(
    'or',
    hosts.flatMap((host) => ends.map((end): Condition => [field, 'like', '%://' + host + end])),
  )
}

// Rows, sort and mode of a new order for one part of a domain. They are frozen in its
// plan, so a later change here never touches an order that already exists.
export function targetRequest(
  type: TargetReportType | TargetLinkReportType,
  domain: string,
  target: MarketTarget,
): Pick<MarketPlan, 'filters' | 'order' | 'mode'> {
  // The bare name and www count as the same website.
  const hosts = marketNames(marketDomain(domain))
  if (type === 'targetKeywords') return { filters: keywordFilters(hosts, target), order: 'traffic' }
  if (type === 'targetPages') return { filters: addressFilters('page_address', hosts, target) }
  return {
    filters:
      target.scope === 'host'
        ? joined(
            'or',
            hosts.map((host): Condition => ['domain_to', '=', host]),
          )
        : addressFilters('url_to', hosts, target),
    order: 'strength',
    mode: type === 'targetReferrers' ? 'one_per_domain' : 'as_is',
  }
}

// The words of the supplier for each frozen sort.
export const sorts = {
  position: [hit + 'rank_group,asc'],
  traffic: [hit + 'etv,desc', hit + 'rank_group,asc'],
  strength: ['rank,desc'],
} as const
