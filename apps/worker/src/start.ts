import { writeFile } from 'node:fs/promises'
import { configuration } from '@crawlfoundry/database/runtime'

// The entry point of the worker image. The market service of a new installation
// waits here for its first provider, before the worker itself is loaded. A
// suggestion source from the installation files already gives it work.
if (
  process.env.CF_TASK === 'market' &&
  process.env.CF_MARKET_MODE === 'installation' &&
  !process.env.CF_SUGGESTION_SOURCE
) {
  const { marketAccount } = await import('@crawlfoundry/database/market-wait')
  const { policy } = await import('@crawlfoundry/core/policy')
  const credentials = await configuration('worker')
  await marketAccount({ ...credentials, policy }, () => writeFile('/tmp/cf-ready', 'ready'))
}
await import('./main.ts')
