import type { SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { AccessSetUp } from './instance-providers.tsx'
import { SiteLocked } from './site-parts.tsx'

// The installation has no access to this provider yet. Its operator sets it up right here,
// everybody else gets the address to send to them.
export function ProviderAccess({
  word,
  name,
  icon,
  done,
  close,
}: {
  word: 'google' | 'bing'
  name: string
  icon: SymbolName
  // The operator is through with it, whatever came of it.
  done: () => void
  close: () => void
}) {
  const { data, href } = usePage()
  if (data.directory?.operator) return <AccessSetUp word={word} close={done} />
  const address = window.location.origin + href('/betreiber', { s: 'providers', setup: word })
  return <SiteLocked name={name} icon={icon} address={address} close={close} />
}
