import type { BingService, IndexMonitors, SpeedService } from '@crawlfoundry/core'
import { googleEnabled, type ProviderOptions } from '@crawlfoundry/core/providers'

type Work = (signal: AbortSignal) => Promise<boolean>
type Options = { connectionKey?: unknown; providers?: ProviderOptions | undefined }
// Work in the background of the server. Each tick adds one lane while there is work, up to the
// given number side by side.
function background(
  work: Work,
  { side, every }: { side: number; every: number },
  signal: AbortSignal,
  failed: (error: unknown) => void,
) {
  const lanes = new Set<Promise<void>>()
  async function run() {
    while (await work(signal));
  }
  const timer = setInterval(() => {
    if (lanes.size >= side) return
    const lane = run()
      .catch(failed)
      .finally(() => lanes.delete(lane))
    lanes.add(lane)
  }, every)
  return async () => {
    clearInterval(timer)
    await Promise.all(lanes)
  }
}

// The index watch. Google answers slowly, so several websites are asked side by side. Without a
// Google login nothing runs.
export function indexSchedule(
  watch: Pick<IndexMonitors, 'work'>,
  options: Options,
  signal: AbortSignal,
  failed: (error: unknown) => void,
) {
  const ready = options.connectionKey && googleEnabled(options.providers)
  const stop = ready
    ? background(
        (signal) => (options.providers?.google ? watch.work(signal) : Promise.resolve(false)),
        { side: 4, every: 5000 },
        signal,
        failed,
      )
    : undefined
  return { close: async () => void (await stop?.()) }
}
// Bing once a day and the loading times of Chrome users once a week, one website after the other.
// The operator can store the keys while the server runs, so the services look for them each time.
export function webmasterSchedule(
  {
    bing,
    speed,
    release,
  }: { bing: Pick<BingService, 'work'>; speed: Pick<SpeedService, 'work'>; release: Work },
  options: Options,
  signal: AbortSignal,
  failed: (error: unknown) => void,
) {
  // Without outside connections the release only clears stored access that has expired.
  const lanes = options.providers?.external ? [bing.work, speed.work, release] : [release]
  const stops = options.connectionKey
    ? lanes.map((work) => background(work, { side: 1, every: 30000 }, signal, failed))
    : []
  return { close: async () => void (await Promise.all(stops.map((stop) => stop()))) }
}
