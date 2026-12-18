# Competitor pool

Every website keeps one competitor pool. Rankings, the competitor analysis and keyword research read and write the same entries, so a competitor followed in rankings appears in the analysis and the other way round.

## States and sources

Each host appears once per website, lowercase and without `www.`. The own domain and its subdomains are never competitors.

- **In the pool** (`confirmed`): chosen by a person. These hosts are the fixed competitors of rankings, at most 10 per website. The limit is checked in the service and again in the database.
- **Suggestion** (`suggested`): found in the result lists of tracked keywords or named elsewhere and waiting for a decision. Platforms such as video sites, social networks, marketplaces and encyclopedias are not shown as suggestions.
- **Hidden** (`hidden`): dismissed. Discovery never brings a hidden host back. Hidden hosts also stay out of the comparison suggestions of the competitor analysis.

Sources record who named a host: `tracking`, `analysis`, `research` or `manual`. A host keeps every source it ever got.

## Discovery and evidence

After the worker computes the host sums of the newest measured day (docs/rankings-read.md), it refreshes the suggestions of that website. It reads the view and segment with the most hosts on that day and keeps up to 40 hosts with at least two keywords. Each entry carries:

- **Keywords**: tracked keywords with the host in the newest result list.
- **Shared**: of those, keywords on which the own website ranks too.
- **Top 10**: keywords with the host in the top 10.
- **Overlap**: share of the own ranking keywords on which the host ranks too.
- **Visibility**: estimated clicks of the host on the tracked keywords against position 1 on every keyword.

A suggestion that only tracking named and that drops out of the newest result lists leaves the pool. Hosts in the pool or hidden keep their state, their evidence is cleared.

Saving a competitor analysis puts its domain into the pool. A new host becomes confirmed while there is room, otherwise it waits as a suggestion.

Taking a host out of the pool makes it a suggestion again when tracked result lists still show it. Otherwise the entry is deleted. Restoring a hidden host works the same way.

## API

Every route needs the app headers `X-Crawl-Session` and `X-Crawl-Access`, takes a JSON body and no query string. Reading needs the keyword module, changing needs edit access to the website. Unknown and foreign websites answer alike.

| Method and path                                      | Body                                                                                                     | Answer                                                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `POST /api/v1/workspaces/{id}/competitors/pool/list` | `{ state?: 'confirmed' \| 'suggested' \| 'hidden', page?: number }`                                      | `CompetitorPool`: one page of 10 entries, the counts of all three states, the limit and `canManage` |
| `PUT /api/v1/workspaces/{id}/competitors/pool`       | `{ domain, state, source?: 'tracking' \| 'analysis' \| 'research' \| 'manual', label?: string \| null }` | `PoolResult` with the entry. A full pool answers 409 `limit_reached`                                |
| `DELETE /api/v1/workspaces/{id}/competitors/pool`    | `{ domain }`                                                                                             | `PoolResult`. An unknown host answers 404                                                           |

The schemas live in `@crawlfoundry/contracts/competitors`, the browser client in `apps/web/src/competitor-pool-api.ts`. The former rankings routes `GET`, `PUT` and `DELETE /rankings/competitors/fixed` stay and read and write the confirmed entries of the pool.

## Upgrade

The upgrade moves the fixed competitors of rankings into the pool first, in the order they were added and with their names. Then it adds the domains of saved competitor analyses and computes the suggestions from the stored host sums. Running it again changes nothing. The former table of fixed competitors stays readable for the database owner and takes no more writes from the app.
