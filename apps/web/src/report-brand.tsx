import type { BrandVars } from '@crawlfoundry/ui'
import { contrastOnWhite, textContrast, type ReportBrand } from '@crawlfoundry/contracts/documents'

// Brand colors as custom properties. An accent too light for text only fills areas.
export function brandStyle(brand: ReportBrand | null | undefined): BrandVars | undefined {
  if (!brand) return undefined
  return {
    '--rp-primary': brand.primary,
    '--rp-accent': brand.accent,
    '--rp-accent-text': contrastOnWhite(brand.accent) >= textContrast ? brand.accent : brand.primary,
  }
}
export function BrandMark({ brand, dark = false }: { brand: ReportBrand; dark?: boolean }) {
  const logo = dark ? (brand.logoDark ?? brand.logoLight) : brand.logoLight
  return logo ? (
    <img className="rp-logo" src={logo} alt={brand.agency} />
  ) : (
    <span className="rp-initials" aria-hidden="true">
      {brand.initials}
    </span>
  )
}
