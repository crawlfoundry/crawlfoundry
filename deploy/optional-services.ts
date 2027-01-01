import type { Installation } from './config.ts'
import { providerTemplates } from './providers.ts'
import { rendererFiles } from './renderer.ts'
import { trackingFiles } from './tracking.ts'

export type OptionalServices = Pick<
  Installation,
  'providers' | 'tracking' | 'agentKeyMode' | 'mapProfile' | 'renderer' | 'lab' | 'github'
>
// The tracking service reads its script under its own account.
export const definitionMode = (name: string) => (name === 'tracking-runtime.mjs' ? 0o444 : 0o600)
// Lab overlays are used only for the isolated launch and worker attachment.
export const labDefinitions = ['lab-firewall.yaml', 'lab.yaml']
export const labFiles = (i: OptionalServices) =>
  i.renderer ? labDefinitions : [...labDefinitions, ...rendererFiles.slice(1)]
export function optionalFiles(i: OptionalServices) {
  return [
    ...providerTemplates(i.providers),
    ...(i.agentKeyMode ? ['agent.yaml'] : []),
    ...(i.mapProfile ? ['maps.yaml'] : []),
    ...(i.tracking?.state === 'enabled' ? trackingFiles : []),
    ...(i.renderer ? rendererFiles : []),
    ...(i.github ? ['github.yaml'] : []),
  ]
}

// Omit only the failed service's overlay. Never persist the temporary selection.
// The next explicit start retries the original configuration.
type Profiles = Pick<Installation, 'providers' | 'tracking'>
export function withoutService(i: Profiles, name: 'umami' | 'suggestions' | 'market'): Profiles {
  if (name === 'umami') return { ...i, tracking: undefined }
  const p = i.providers
  // A failed file profile falls back to the installation account. Its overlay
  // stays in the runtime, but nothing waits for it and it is not started again.
  if (name === 'market' && p?.cloudMetrics)
    return {
      ...i,
      providers: p.suggestions || p.linkedUmami ? { ...p, cloudMetrics: undefined } : undefined,
    }
  if (name === 'market')
    return p?.marketSupplier ? { ...i, providers: { ...p, marketSupplier: undefined } } : i
  if (!p?.suggestions) return i
  return {
    ...i,
    providers:
      p.external || p.linkedUmami || p.marketLibrary || p.connect || p.cloudMetrics
        ? { ...p, suggestions: false, direct: undefined }
        : undefined,
  }
}

export function serviceState(item?: { State: string; Health?: string | undefined }) {
  if (!item) return 'absent'
  return item.State === 'running' ? item.Health || item.State : item.State
}
