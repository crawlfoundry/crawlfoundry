import type { MarketHit } from '@crawlfoundry/contracts/documents'
import { CutAddress } from './cut-address.tsx'

// The address of a saved position, or its host when the path may not be shown.
export function HitAddress({ hit: { url, cut } }: { hit: MarketHit }) {
  return cut ? (
    <CutAddress host={new URL(url).hostname} />
  ) : (
    <a href={url} target="_blank" rel="noopener noreferrer">
      <bdi>{url}</bdi>
    </a>
  )
}
