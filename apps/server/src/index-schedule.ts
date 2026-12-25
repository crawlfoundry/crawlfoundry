import type { IndexMonitors } from '@crawlfoundry/core'
import type { ProviderOptions } from '@crawlfoundry/core/providers'

// The background of the index watch. Google answers slowly, so several websites are asked side by
// side. Each tick adds one lane while there is work. Without a Google login nothing runs.
export function indexSchedule(
  watch: Pick<IndexMonitors, 'work'>,
  options: { connectionKey?: unknown; providers?: ProviderOptions | undefined },
  signal: AbortSignal,
  failed: (error: unknown) => void,
) {
  const lanes = new Set<Promise<void>>()
  async function run() {
    while (await watch.work(signal));
  }
  const ready = options.connectionKey && options.providers?.external && options.providers.google
  const timer = ready
    ? setInterval(() => {
        if (lanes.size >= 4) return
        const lane = run()
          .catch(failed)
          .finally(() => lanes.delete(lane))
        lanes.add(lane)
      }, 5000)
    : undefined
  return {
    async close() {
      clearInterval(timer)
      await Promise.all(lanes)
    },
  }
}
