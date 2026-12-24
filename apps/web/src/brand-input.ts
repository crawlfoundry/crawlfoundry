import { bareDomain, readDomainInput } from './domain-input.ts'

export type KnownSite = { domain: string; displayName?: string | undefined }
// `guessed`: the name was derived from the address, so the person confirms it.
export type BrandInput = { brand: string; domain: string | null; guessed: boolean }

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

// "shop.garten-werk.co.uk" becomes "Garten Werk".
export function brandOfDomain(domain: string) {
  const labels = bareDomain(domain).split('.').slice(0, -1)
  if (labels.length > 1 && /^(?:com?|org|net|ac|gv|or)$/.test(labels.at(-1)!)) labels.pop()
  return labels
    .at(-1)!
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

// One field for a brand or its website. A name that only looks a little like an
// address ("Dr. Oetker") stays a name.
export function readBrandInput(raw: string, sites: readonly KnownSite[]): BrandInput | null {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return null
  const input = readDomainInput(text)
  const domain = input.kind === 'domain' ? bareDomain(input.domain) : null
  const own = sites.find((site) =>
    domain ? bareDomain(site.domain) === domain : !!site.displayName && same(site.displayName, text),
  )
  if (own)
    return {
      brand: own.displayName ?? brandOfDomain(own.domain),
      domain: bareDomain(own.domain),
      guessed: !own.displayName,
    }
  return domain
    ? { brand: brandOfDomain(domain), domain, guessed: true }
    : { brand: text.slice(0, 120), domain: null, guessed: false }
}

// The websites of the person that fit the typed text. Everything while the field
// is empty, nothing once one of them is entered.
export function ownSites(raw: string, sites: readonly KnownSite[]) {
  const text = raw.trim().toLowerCase()
  const names = [...new Set(sites.map((site) => bareDomain(site.domain)))]
  if (names.includes(text)) return []
  const fits = new Set(
    sites
      .filter((site) =>
        [site.domain, site.displayName ?? ''].some((v) => v.toLowerCase().includes(text)),
      )
      .map((site) => bareDomain(site.domain)),
  )
  return names.filter((name) => fits.has(name)).slice(0, 8)
}
