import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { SaveOrganizationBrand, type BrandSuggestion } from '@crawlfoundry/contracts/shared-reports'
import { evidence, reportDelivery, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand } from './modules.ts'
import { briefAddress, readAddress } from './page-address.ts'

// The default of the organization, without a website in between.
export const organizationBrand = (db: Database, actor: Principal, org: OrganizationId) =>
  db.read(actor, (tx) => reportDelivery.organizationBrand(tx, OrganizationId.parse(org)))

export async function saveOrganizationBrand(
  db: Database,
  actor: Principal,
  org: OrganizationId,
  raw: SaveOrganizationBrand,
) {
  const input = SaveOrganizationBrand.parse(raw)
  const team = OrganizationId.parse(org)
  return await db.write(actor, async (tx) => {
    const result = await reportDelivery.saveOrganizationBrand(tx, team, input)
    if (result !== 'ok') throw new Fault(result)
    return reportDelivery.organizationBrand(tx, team)
  })
}

const noHints = { primary: null, accent: null, font: null, logoLight: null, logoDark: null }

// Colors, type and logo as the start page of the own website shows them (brand-hints.ts).
// Nothing is stored. Whoever asked takes over what fits.
export async function suggestBrand(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
): Promise<BrandSuggestion> {
  const site = WorkspaceId.parse(id)
  const address = await moduleCommand('reports', db, actor, site, async (tx, s) => {
    const { origin } = await evidence.origin(tx, s)
    return origin ?? 'https://' + s.domain
  })
  // A sample or an internal website has no public address to read.
  const page = briefAddress(address) && (await readAddress(db, actor, site, 'brand', address))
  if (!page?.brand) return { url: address, reached: false, ...noHints }
  return { url: page.url, reached: true, ...page.brand }
}
