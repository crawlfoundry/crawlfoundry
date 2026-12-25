import type { Closure, ClosureKind } from '@crawlfoundry/contracts/closure'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { OrgView } from '@crawlfoundry/contracts/organization'

export type ArchiveRow = {
  key: string
  kind: ClosureKind
  id: string
  name: string
  at: number
  // The own entry. A website that went along with its client or organization has none.
  closure?: Closure
  together?: string
  site?: WorkspaceOverview
}

// The archive lists every website that can still be read, also those that went along.
// The trash only names what was deleted, nothing in it can be opened.
export function archiveRows(
  items: Closure[],
  state: Closure['state'],
  view: OrgView,
  archived: WorkspaceOverview[],
): ArchiveRow[] {
  const own = archived.filter((site) => site.organizationId === view.organization.organizationId)
  const entries = items.filter((item) => item.state === state)
  const known = new Set(items.filter((item) => item.kind === 'site').map((item) => item.id))
  const clientOf = new Map(view.sites.map((site) => [site.workspaceId, site.customerId]))
  const taken = new Set<string>()
  const along = (parent: Closure): ArchiveRow[] => {
    if (state !== 'archived' || parent.kind === 'site') return []
    return own.flatMap((site) => {
      const { workspaceId } = site
      if (known.has(workspaceId) || taken.has(workspaceId)) return []
      if (parent.kind === 'customer' && clientOf.get(workspaceId) !== parent.id) return []
      taken.add(workspaceId)
      return [
        {
          key: 'site-' + workspaceId,
          kind: 'site' as const,
          id: workspaceId,
          name: site.domain,
          at: parent.at,
          together: parent.name,
          site,
        },
      ]
    })
  }
  // Clients claim their websites before the organization takes the rest.
  const customers = new Map(
    entries.filter((item) => item.kind === 'customer').map((item) => [item.id, along(item)]),
  )
  return entries.flatMap((closure) => {
    const { kind, id, name, at } = closure
    const site = kind === 'site' ? own.find((x) => x.workspaceId === id) : undefined
    return [
      { key: kind + '-' + id, kind, id, name, at, closure, ...(site && { site }) },
      ...(kind === 'customer' ? (customers.get(id) ?? []) : along(closure)),
    ]
  })
}

const plain = (text: string) => text.trim().toLowerCase()
export const sameText = (a: string, b: string) => plain(a) === plain(b)

export const daysLeft = (due: number, now: number) => Math.max(0, Math.ceil((due - now) / 86400000))

// What a search without a result in the lists meant.
export const findAway = <T extends Pick<Closure, 'name'>>(items: T[], term: string) => {
  const word = plain(term)
  return word ? items.find((item) => plain(item.name).includes(word)) : undefined
}
