import type { Installation } from './config.ts'

// Omit only the failed service's overlay. Never persist the temporary selection.
// The next explicit start retries the original configuration.
type Profiles = Pick<Installation, 'providers' | 'tracking'>
export function withoutService(i: Profiles, name: 'umami' | 'suggestions' | 'market'): Profiles {
  if (name === 'umami') return { ...i, tracking: undefined }
  const p = i.providers
  // A failed file profile falls back to the installation account. Its overlay
  // stays in the runtime, but nothing waits for it and it is not started again.
  if (name === 'market')
    return p?.marketSupplier ? { ...i, providers: { ...p, marketSupplier: undefined } } : i
  if (!p?.suggestions) return i
  return {
    ...i,
    providers:
      p.external || p.marketLibrary ? { ...p, suggestions: false, direct: undefined } : undefined,
  }
}

export function serviceState(item?: { State: string; Health?: string | undefined }) {
  if (!item) return 'absent'
  return item.State === 'running' ? item.Health || item.State : item.State
}
